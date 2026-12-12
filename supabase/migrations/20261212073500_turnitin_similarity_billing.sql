create table public.turnitin_similarity_accounts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  enabled boolean not null default false,
  available_credits integer not null default 0 check (available_credits >= 0)
);

create table public.turnitin_similarity_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.turnitin_similarity_accounts(user_id) on delete cascade,
  job_id uuid references public.turnitin_jobs(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  event_type text not null check (event_type in ('grant', 'reserve', 'consume', 'release', 'refund')),
  available_delta integer not null,
  note text,
  created_at timestamptz not null default now()
);

create index turnitin_similarity_ledger_customer_idx
  on public.turnitin_similarity_ledger(user_id, created_at desc);

alter table public.turnitin_similarity_accounts enable row level security;
alter table public.turnitin_similarity_ledger enable row level security;
revoke all on public.turnitin_similarity_accounts, public.turnitin_similarity_ledger from public, anon, authenticated;
grant select on public.turnitin_similarity_accounts, public.turnitin_similarity_ledger to service_role;

alter table public.turnitin_jobs
  add column similarity_billing boolean not null default false;

-- Older jobs keep the billing pool that originally funded them.
create function public.turnitin_guard_similarity_billing()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.similarity_billing is distinct from old.similarity_billing then
      raise exception 'TURNITIN_BILLING_POOL_IMMUTABLE';
    end if;
    return new;
  end if;

  if (new.upstream_provider = 'turnsdetect' and new.report_format is not distinct from 'turnitin_similarity')
      is distinct from new.similarity_billing then
    raise exception 'TURNITIN_SIMILARITY_BILLING_REQUIRED';
  end if;
  if new.similarity_billing and (
    new.billing_mode is distinct from 'prepaid' or not exists (
      select 1 from public.turnitin_similarity_accounts
      where user_id = new.user_id and enabled
    )
  ) then
    raise exception 'TURNITIN_SIMILARITY_ACCESS_REQUIRED';
  end if;
  return new;
end;
$$;

create trigger turnitin_similarity_billing_guard
before insert or update of similarity_billing on public.turnitin_jobs
for each row execute function public.turnitin_guard_similarity_billing();

create function public.turnitin_admin_similarity_account(
  _user_id uuid, _admin_id uuid, _enabled boolean, _quantity integer, _reason text, _operation_id uuid
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_role(_admin_id, 'admin') then
    raise exception 'ADMIN_REQUIRED';
  end if;
  if (_enabled is null) = (_quantity is null) then
    raise exception 'TURNITIN_SIMILARITY_INVALID_ACTION';
  end if;

  if _enabled is not null then
    insert into public.turnitin_similarity_accounts (user_id, enabled)
    values (_user_id, _enabled)
    on conflict (user_id) do update set enabled = excluded.enabled;
  else
    if _quantity not between 1 and 10000 or length(btrim(coalesce(_reason, ''))) not between 3 and 500 or _operation_id is null then
      raise exception 'TURNITIN_SIMILARITY_INVALID_GRANT';
    end if;
    -- Lock the wallet before checking for a replay of this grant.
    perform 1 from public.turnitin_similarity_accounts where user_id = _user_id for update;
    if exists (
      select 1 from public.turnitin_similarity_ledger
      where id = _operation_id and user_id = _user_id and actor_id = _admin_id
        and event_type = 'grant' and available_delta = _quantity and note = _reason
    ) then return; end if;
    update public.turnitin_similarity_accounts
      set available_credits = available_credits + _quantity
      where user_id = _user_id and enabled;
    if not found then raise exception 'TURNITIN_SIMILARITY_ACCESS_REQUIRED'; end if;
    insert into public.turnitin_similarity_ledger (id, user_id, actor_id, event_type, available_delta, note)
    values (_operation_id, _user_id, _admin_id, 'grant', _quantity, _reason);
  end if;

  insert into public.customer_admin_audit (customer_id, admin_id, action, details)
  values (
    _user_id, _admin_id,
    case when _enabled is null then 'turnitin_similarity_credits_granted' else 'turnitin_similarity_access_changed' end,
    jsonb_strip_nulls(jsonb_build_object('enabled', _enabled, 'quantity', _quantity, 'reason', _reason, 'operation_id', _operation_id))
  );
end;
$$;

-- Lock each job for exactly-once transitions, and debit the separate balance atomically.
create function public.turnitin_apply_similarity_credit(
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
        where user_id = _user_id and enabled and available_credits > 0;
      if not found then raise exception 'TURNITIN_SIMILARITY_NO_CREDIT'; end if;
      delta := -1;
      update public.turnitin_jobs set credit_state = 'reserved', reservation_version = reservation_version + 1,
        reserved_at = now() where id = _job_id;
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
    update public.turnitin_similarity_accounts set available_credits = available_credits + 1 where user_id = _user_id;
    if not found then raise exception 'TURNITIN_SIMILARITY_ACCOUNT_NOT_FOUND'; end if;
  end if;
  insert into public.turnitin_similarity_ledger (user_id, job_id, event_type, available_delta, note)
    values (_user_id, _job_id, _action, delta, _note);
  return true;
end;
$$;

-- Route the existing lifecycle and recovery RPCs by the job's immutable billing pool.
alter function public.turnitin_reserve_credit(uuid, uuid) rename to turnitin_reserve_standard_credit;
alter function public.turnitin_consume_reserved_credit(uuid, uuid, text) rename to turnitin_consume_standard_credit;
alter function public.turnitin_release_reserved_credit(uuid, uuid, text) rename to turnitin_release_standard_credit;
alter function public.turnitin_refund_consumed_credit(uuid, uuid, text) rename to turnitin_refund_standard_credit;

create function public.turnitin_reserve_credit(_user_id uuid, _job_id uuid)
returns table(batch_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.turnitin_jobs where id = _job_id and user_id = _user_id and similarity_billing) then
    perform public.turnitin_apply_similarity_credit(_user_id, _job_id, 'reserve', null);
    return query select null::uuid, null::timestamptz;
  else
    return query select * from public.turnitin_reserve_standard_credit(_user_id, _job_id);
  end if;
end;
$$;

create function public.turnitin_consume_reserved_credit(_user_id uuid, _job_id uuid, _upstream_submission_id text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.turnitin_jobs where id = _job_id and user_id = _user_id and similarity_billing) then
    return public.turnitin_apply_similarity_credit(_user_id, _job_id, 'consume', null, _upstream_submission_id);
  end if;
  return public.turnitin_consume_standard_credit(_user_id, _job_id, _upstream_submission_id);
end;
$$;

create function public.turnitin_release_reserved_credit(_user_id uuid, _job_id uuid, _reason text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.turnitin_jobs where id = _job_id and user_id = _user_id and similarity_billing) then
    return public.turnitin_apply_similarity_credit(_user_id, _job_id, 'release', _reason);
  end if;
  return public.turnitin_release_standard_credit(_user_id, _job_id, _reason);
end;
$$;

create function public.turnitin_refund_consumed_credit(_user_id uuid, _job_id uuid, _reason text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  refund_id uuid;
begin
  if exists (select 1 from public.turnitin_jobs where id = _job_id and user_id = _user_id and similarity_billing) then
    perform public.turnitin_apply_similarity_credit(_user_id, _job_id, 'refund', _reason);
    select id into refund_id from public.turnitin_similarity_ledger where job_id = _job_id and event_type = 'refund';
    return refund_id;
  end if;
  return public.turnitin_refund_standard_credit(_user_id, _job_id, _reason);
end;
$$;

revoke all on function
  public.turnitin_guard_similarity_billing(),
  public.turnitin_apply_similarity_credit(uuid, uuid, text, text, text),
  public.turnitin_reserve_standard_credit(uuid, uuid),
  public.turnitin_consume_standard_credit(uuid, uuid, text),
  public.turnitin_release_standard_credit(uuid, uuid, text),
  public.turnitin_refund_standard_credit(uuid, uuid, text)
from public, anon, authenticated, service_role;

revoke all on function
  public.turnitin_admin_similarity_account(uuid, uuid, boolean, integer, text, uuid),
  public.turnitin_reserve_credit(uuid, uuid),
  public.turnitin_consume_reserved_credit(uuid, uuid, text),
  public.turnitin_release_reserved_credit(uuid, uuid, text),
  public.turnitin_refund_consumed_credit(uuid, uuid, text)
from public, anon, authenticated;

grant execute on function
  public.turnitin_admin_similarity_account(uuid, uuid, boolean, integer, text, uuid),
  public.turnitin_reserve_credit(uuid, uuid),
  public.turnitin_consume_reserved_credit(uuid, uuid, text),
  public.turnitin_release_reserved_credit(uuid, uuid, text),
  public.turnitin_refund_consumed_credit(uuid, uuid, text)
to service_role;
