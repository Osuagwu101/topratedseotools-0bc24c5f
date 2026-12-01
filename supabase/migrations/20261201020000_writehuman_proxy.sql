-- WriteHuman one-click proxy: short-lived writer sessions. The shared login stays in tool_authorized_sessions.
create table if not exists public.writehuman_proxy_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  source_kind text not null check (source_kind in ('order', 'grant')),
  source_id text not null,
  status text not null default 'issued' check (status in ('issued', 'active', 'expired', 'revoked')),
  created_at timestamptz not null default now(),
  activated_at timestamptz null,
  last_seen_at timestamptz null,
  expires_at timestamptz not null
);
create index if not exists writehuman_proxy_sessions_user_idx on public.writehuman_proxy_sessions (user_id, created_at desc);
alter table public.writehuman_proxy_sessions enable row level security;
revoke all on table public.writehuman_proxy_sessions from anon;
revoke all on table public.writehuman_proxy_sessions from authenticated;
grant all on table public.writehuman_proxy_sessions to service_role;

-- One-click stays off until the proxy is verified live.
insert into public.tool_settings (tool_slug, enabled, one_click_auth_enabled, launch_mode)
values ('writehuman', true, false, 'new_tab')
on conflict (tool_slug) do nothing;
