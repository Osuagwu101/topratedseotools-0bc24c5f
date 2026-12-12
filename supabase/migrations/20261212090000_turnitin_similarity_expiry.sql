alter table public.turnitin_similarity_accounts
  add column expires_at timestamptz,
  add column period_started_at timestamptz not null default '-infinity';

alter table public.turnitin_similarity_ledger
  drop constraint turnitin_similarity_ledger_event_type_check,
  add constraint turnitin_similarity_ledger_event_type_check
    check (event_type in ('grant', 'reserve', 'consume', 'release', 'refund', 'expire'));

create function public.turnitin_admin_manage_similarity_account(
  _user_id uuid, _admin_id uuid, _enabled boolean, _quantity integer, _reason text,
  _operation_id uuid, _validity text, _custom_expiry timestamptz
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  wallet public.turnitin_similarity_accounts%rowtype;
  at_time timestamptz;
  expiry timestamptz;
  action_name text;
begin
  if not public.has_role(_admin_id, 'admin') then
    raise exception 'ADMIN_REQUIRED';
  end if;
  if (_enabled is not null and _quantity is not null)
    or (_enabled is null and _quantity is null and _validity is null) then
    raise exception 'TURNITIN_SIMILARITY_INVALID_ACTION';
  end if;
  if _quantity is not null and (
    _quantity not between 1 and 10000 or length(btrim(coalesce(_reason, ''))) not between 3 and 500 or _operation_id is null
  ) then
    raise exception 'TURNITIN_SIMILARITY_INVALID_GRANT';
  end if;

  insert into public.turnitin_similarity_accounts (user_id) values (_user_id)
    on conflict (user_id) do nothing;
  select * into wallet from public.turnitin_similarity_accounts where user_id = _user_id for update;

  if _quantity is not null and exists (
    select 1 from public.turnitin_similarity_ledger
    where id = _operation_id and user_id = _user_id and actor_id = _admin_id
      and event_type = 'grant' and available_delta = _quantity and note = _reason
  ) then return; end if;

  at_time := clock_timestamp();
  case coalesce(_validity, 'keep')
    when 'keep' then expiry := wallet.expires_at;
    when 'weekly' then expiry := at_time + interval '168 hours';
    when 'monthly' then expiry := ((at_time at time zone 'Africa/Lagos') + interval '1 month') at time zone 'Africa/Lagos';
    when 'custom' then expiry := _custom_expiry;
    else raise exception 'TURNITIN_SIMILARITY_INVALID_EXPIRY';
  end case;
  if _validity is not null and (expiry is null or not isfinite(expiry) or expiry <= at_time) then
    raise exception 'TURNITIN_SIMILARITY_INVALID_EXPIRY';
  end if;
  if _quantity is not null and not wallet.enabled then
    raise exception 'TURNITIN_SIMILARITY_ACCESS_REQUIRED';
  end if;
  if (_enabled is true or _quantity is not null) and (expiry is null or expiry <= at_time) then
    raise exception 'TURNITIN_SIMILARITY_EXPIRY_REQUIRED';
  end if;

  -- A new period cannot revive expired credits or receive refunds from an older period.
  if wallet.expires_at <= at_time and expiry > at_time then
    if wallet.available_credits > 0 then
      insert into public.turnitin_similarity_ledger (user_id, actor_id, event_type, available_delta, note)
      values (_user_id, _admin_id, 'expire', -wallet.available_credits, 'Unused credits expired at the end of the previous period.');
    end if;
    wallet.available_credits := 0;
    wallet.period_started_at := at_time;
  end if;
  update public.turnitin_similarity_accounts
    set enabled = coalesce(_enabled, wallet.enabled),
      available_credits = wallet.available_credits + coalesce(_quantity, 0),
      period_started_at = wallet.period_started_at,
      expires_at = expiry
    where user_id = _user_id;

  if _quantity is not null then
    insert into public.turnitin_similarity_ledger (id, user_id, actor_id, event_type, available_delta, note)
    values (_operation_id, _user_id, _admin_id, 'grant', _quantity, _reason);
    action_name := 'turnitin_similarity_credits_granted';
  elsif _enabled is not null then
    action_name := 'turnitin_similarity_access_changed';
  else
    action_name := 'turnitin_similarity_expiry_changed';
  end if;
  insert into public.customer_admin_audit (customer_id, admin_id, action, details)
  values (_user_id, _admin_id, action_name, jsonb_strip_nulls(jsonb_build_object(
    'enabled', _enabled, 'quantity', _quantity, 'reason', _reason, 'operation_id', _operation_id,
    'previous_expires_at', wallet.expires_at, 'expires_at', expiry, 'validity', _validity
  )));
end;
$$;

revoke all on function public.turnitin_admin_manage_similarity_account(uuid, uuid, boolean, integer, text, uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.turnitin_admin_manage_similarity_account(uuid, uuid, boolean, integer, text, uuid, text, timestamptz)
  to service_role;

-- Older deployed clients can keep an active expiry during the rollout.
create or replace function public.turnitin_admin_similarity_account(
  _user_id uuid, _admin_id uuid, _enabled boolean, _quantity integer, _reason text, _operation_id uuid
)
returns void language sql security definer set search_path = '' as $$
  select public.turnitin_admin_manage_similarity_account(
    _user_id, _admin_id, _enabled, _quantity, _reason, _operation_id, null, null
  );
$$;

create or replace function public.turnitin_apply_similarity_credit(
  _user_id uuid, _job_id uuid, _action text, _note text, _upstream_id text default null
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  job public.turnitin_jobs%rowtype;
  delta integer := 0;
begin
  select * into job from public.turnitin_jobs
    where id = _job_id and user_id = _user_id and similarity_billing
    for update;
  if not found then raise exception 'TURNITIN_JOB_NOT_FOUND'; end if;

  case _action
    when 'reserve' then
      if job.credit_state in ('reserved', 'consumed') then return true; end if;
      if job.credit_state <> 'none' or job.status <> 'uploading' or job.reservation_version > 0 then
        raise exception 'TURNITIN_CREDIT_NOT_RESERVABLE';
      end if;
      update public.turnitin_similarity_accounts set available_credits = available_credits - 1
        where user_id = _user_id and enabled and available_credits > 0
          and (expires_at is null or expires_at > clock_timestamp());
      if not found then raise exception 'TURNITIN_SIMILARITY_NO_CREDIT'; end if;
      delta := -1;
      update public.turnitin_jobs set credit_state = 'reserved', reservation_version = reservation_version + 1,
        reserved_at = clock_timestamp() where id = _job_id;
    when 'consume' then
      if coalesce(_upstream_id, '') = '' or job.upstream_submission_id is distinct from _upstream_id then
        raise exception 'TURNITIN_UPSTREAM_ID_CONFLICT';
      end if;
      if job.credit_state = 'consumed' then return true; end if;
      if job.credit_state <> 'reserved' then raise exception 'TURNITIN_CREDIT_NOT_RESERVED'; end if;
      update public.turnitin_jobs set credit_state = 'consumed', consumed_at = now() where id = _job_id;
    when 'release' then
      if job.credit_state <> 'reserved' or job.upstream_submission_id is not null then return false; end if;
      delta := 1;
      update public.turnitin_jobs set credit_state = 'none', reserved_at = null where id = _job_id;
    when 'refund' then
      if job.credit_state = 'refunded' then return true; end if;
      if job.credit_state <> 'consumed' then raise exception 'TURNITIN_CREDIT_NOT_CONSUMED'; end if;
      delta := 1;
      update public.turnitin_jobs set credit_state = 'refunded', refunded_at = now() where id = _job_id;
    else
      raise exception 'TURNITIN_SIMILARITY_INVALID_ACTION';
  end case;

  if delta = 1 then
    update public.turnitin_similarity_accounts set available_credits = available_credits + 1
      where user_id = _user_id and (expires_at is null or expires_at > clock_timestamp())
        and job.reserved_at >= period_started_at;
    if not found then
      delta := 0;
    end if;
  end if;
  insert into public.turnitin_similarity_ledger (user_id, job_id, event_type, available_delta, note)
    values (_user_id, _job_id, _action, delta, _note);
  return true;
end;
$$;

