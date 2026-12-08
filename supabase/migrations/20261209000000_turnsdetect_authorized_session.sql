create table if not exists public.turnitin_turnsdetect_authorized_session (
  id text primary key check (id = 'primary'),
  encrypted_payload text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.turnitin_turnsdetect_authorized_session enable row level security;
revoke all on table public.turnitin_turnsdetect_authorized_session from public, anon, authenticated;
grant select, insert, update, delete on table public.turnitin_turnsdetect_authorized_session to service_role;
