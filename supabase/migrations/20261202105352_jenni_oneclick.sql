-- Jenni uses Firebase credentials; keep them separate from the cookie-only WriteHuman vault.
create table if not exists public.jenni_authorized_sessions (
 slot text primary key check(slot = 'primary'),
 status text not null default 'removed' check(status in ('verified','removed')),
 encrypted_payload text,
 identity_hash text,
 updated_by uuid references auth.users(id) on delete set null,
 updated_at timestamptz not null default now(),
 verified_at timestamptz,
 expires_at timestamptz
);
create table if not exists public.jenni_proxy_sessions (
 id uuid primary key default gen_random_uuid(),
 token_hash text not null unique,
 user_id uuid not null references auth.users(id) on delete cascade,
 mode text not null check(mode in ('admin_test','writer')),
 identity_hash text not null,
 status text not null default 'issued' check(status in ('issued','active','revoked','expired')),
 created_at timestamptz not null default now(),
 activated_at timestamptz,
 expires_at timestamptz not null
);
create index if not exists jenni_proxy_sessions_user_idx on public.jenni_proxy_sessions(user_id,created_at desc);
alter table public.jenni_authorized_sessions enable row level security;
alter table public.jenni_proxy_sessions enable row level security;
revoke all on public.jenni_authorized_sessions,public.jenni_proxy_sessions from public,anon,authenticated;
grant select,insert,update,delete on public.jenni_authorized_sessions,public.jenni_proxy_sessions to service_role;
-- Do not sell or activate a new connector before real-session and document-privacy tests.
insert into public.tool_settings(tool_slug,enabled,one_click_auth_enabled,launch_mode)
values('jenni',false,false,'new_tab') on conflict(tool_slug) do nothing;
