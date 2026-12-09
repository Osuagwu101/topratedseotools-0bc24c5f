create table if not exists public.turnitin_routing_settings (
  id text primary key check (id = 'primary'),
  provider text not null default 'originality_report'
    check (provider in ('originality_report', 'turnsdetect')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.turnitin_routing_settings enable row level security;
revoke all on public.turnitin_routing_settings from public, anon, authenticated;
grant select, insert, update on public.turnitin_routing_settings to service_role;
insert into public.turnitin_routing_settings (id) values ('primary') on conflict do nothing;

alter table public.turnitin_jobs add column if not exists turnsdetect_upload_claimed_at timestamptz;
