create table public.chatgpt_work_mode_setting (
  id boolean primary key default true check (id),
  enabled boolean not null default false
);

alter table public.chatgpt_work_mode_setting enable row level security;
revoke all on public.chatgpt_work_mode_setting from public, anon, authenticated;
grant select, update on public.chatgpt_work_mode_setting to service_role;
insert into public.chatgpt_work_mode_setting (id) values (true);
