-- The credential-free account row is a foreign-key anchor. QuillBot launches
-- use the assigned private workspace provider, never this account's credentials.
insert into public.tool_accounts (id, tool_slug, access_type, label, max_capacity, status, enabled)
values ('0f0d693a-74c0-4f96-b3cf-9bca249eaf87', 'quillbot', 'shared',
        'Season of Love giveaway grants', 10, 'other', false);

create table public.quillbot_giveaway (
  id boolean primary key default true check (id),
  starts_at timestamptz,
  claimed_count integer not null default 0 check (claimed_count between 0 and 10),
  grant_account_id uuid not null references public.tool_accounts(id)
);

insert into public.quillbot_giveaway (grant_account_id)
values ('0f0d693a-74c0-4f96-b3cf-9bca249eaf87');

create table public.quillbot_giveaway_claims (
  user_id uuid primary key references auth.users(id) on delete cascade,
  grant_id uuid references public.tool_access_grants(id) on delete set null,
  claimed_at timestamptz not null,
  expires_at timestamptz not null
);

alter table public.quillbot_giveaway enable row level security;
alter table public.quillbot_giveaway_claims enable row level security;
revoke all on public.quillbot_giveaway, public.quillbot_giveaway_claims from public, anon, authenticated;
grant select, update on public.quillbot_giveaway to service_role;
grant select, insert on public.quillbot_giveaway_claims to service_role;

create function public.claim_quillbot_giveaway(p_user_id uuid)
returns table (result text, access_expires_at timestamptz)
language plpgsql
set search_path = ''
as $$
declare
  campaign public.quillbot_giveaway%rowtype;
  claim_time timestamptz;
  claim_expiry timestamptz;
  new_grant_id uuid;
begin
  -- Serialize the count check, claim and grant in one transaction.
  select * into campaign from public.quillbot_giveaway where id = true for update;
  claim_time := clock_timestamp();

  select c.expires_at into claim_expiry
    from public.quillbot_giveaway_claims c where c.user_id = p_user_id;
  if found then
    return query select 'already_claimed'::text, claim_expiry;
    return;
  end if;

  if campaign.starts_at is null or claim_time < campaign.starts_at
     or claim_time >= campaign.starts_at + interval '24 hours' or campaign.claimed_count >= 10 then
    return query select 'closed'::text, null::timestamptz;
    return;
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id and account_status = 'active') then
    return query select 'ineligible'::text, null::timestamptz;
    return;
  end if;

  if exists (
    select 1 from public.tool_access_grants
    where user_id = p_user_id and tool_slug = 'quillbot' and status = 'active'
      and (expires_at is null or expires_at > claim_time)
  ) or exists (
    select 1 from public.tool_orders
    where user_id = p_user_id and tool_slug = 'quillbot' and status = 'approved'
      and payment_status = 'successful' and (expires_at is null or expires_at > claim_time)
      and (access_type is distinct from 'private' or fulfilment_status = 'active')
  ) then
    return query select 'already_has_access'::text, null::timestamptz;
    return;
  end if;

  if not exists (
    select 1 from public.tool_settings
    where tool_slug = 'quillbot' and enabled is distinct from false and one_click_auth_enabled
  ) or not exists (
    select 1 from public.quillbot_provider_accounts a
    left join public.quillbot_user_controls c on c.user_id = p_user_id
    where a.account_key = coalesce(c.provider_account_key, 'account_1')
      and a.status = 'stored' and a.encrypted_payload is not null
      and coalesce(c.status, 'active') = 'active'
  ) then
    return query select 'unavailable'::text, null::timestamptz;
    return;
  end if;

  update public.tool_access_grants
    set status = 'revoked', updated_at = claim_time
    where user_id = p_user_id and tool_slug = 'quillbot' and status = 'active'
      and expires_at <= claim_time;

  claim_expiry := claim_time + interval '72 hours';
  insert into public.tool_access_grants (user_id, tool_slug, access_type, account_id, granted_at, expires_at, notes)
    values (p_user_id, 'quillbot', 'shared', campaign.grant_account_id, claim_time, claim_expiry, 'Season of Love giveaway')
    on conflict (user_id, tool_slug) where status = 'active' do nothing
    returning id into new_grant_id;
  if new_grant_id is null then
    return query select 'already_has_access'::text, null::timestamptz;
    return;
  end if;

  insert into public.quillbot_giveaway_claims (user_id, grant_id, claimed_at, expires_at)
    values (p_user_id, new_grant_id, claim_time, claim_expiry);
  update public.quillbot_giveaway set claimed_count = claimed_count + 1 where id = true;
  return query select 'claimed'::text, claim_expiry;
end;
$$;

revoke execute on function public.claim_quillbot_giveaway(uuid) from public, anon, authenticated;
grant execute on function public.claim_quillbot_giveaway(uuid) to service_role;
