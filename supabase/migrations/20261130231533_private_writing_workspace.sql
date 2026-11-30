-- Provider-independent private drafts on TopRatedSEOTools only.
create table if not exists public.writing_workspace_controls (
 user_id uuid primary key references auth.users(id),
 device_limit integer not null default 2 check (device_limit between 1 and 10),
 daily_processing_limit integer not null default 25 check (daily_processing_limit between 1 and 10000),
 status text not null default 'active' check (status in ('active','suspended')),
 updated_at timestamptz not null default now()
);
create table if not exists public.writing_workspace_devices (
 user_id uuid not null references auth.users(id),
 fingerprint text not null check (fingerprint ~ '^[a-f0-9]{32}$'),
 first_seen_at timestamptz not null default now(),
 last_seen_at timestamptz not null default now(),
 primary key (user_id,fingerprint)
);
create table if not exists public.writing_workspace_drafts (
 id uuid primary key,
 user_id uuid not null references auth.users(id),
 title text not null check (length(title) between 1 and 160),
 body text not null default '' check (length(body)<=200000),
 revision integer not null default 1 check(revision>0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists writing_workspace_drafts_owner_time on public.writing_workspace_drafts(user_id,updated_at desc,id);
alter table public.writing_workspace_controls enable row level security;
alter table public.writing_workspace_devices enable row level security;
alter table public.writing_workspace_drafts enable row level security;
revoke all on public.writing_workspace_controls,public.writing_workspace_devices,public.writing_workspace_drafts from anon,authenticated;
grant all on public.writing_workspace_controls,public.writing_workspace_devices,public.writing_workspace_drafts to service_role;
grant select on public.writing_workspace_drafts to authenticated;
create policy workspace_controls_server on public.writing_workspace_controls to service_role using(true) with check(true);
create policy workspace_devices_server on public.writing_workspace_devices to service_role using(true) with check(true);
create policy workspace_drafts_server on public.writing_workspace_drafts to service_role using(true) with check(true);
create policy workspace_drafts_owner on public.writing_workspace_drafts for select to authenticated using ((select auth.uid())=user_id);

create or replace function public.writing_workspace_register_device(_user uuid,_device text)
returns boolean language plpgsql security invoker set search_path=public as $$
declare c public.writing_workspace_controls;n integer;
begin
 if _device is null or _device !~ '^[a-f0-9]{32}$' then return false;end if;
 insert into public.writing_workspace_controls(user_id) values(_user) on conflict do nothing;
 select * into c from public.writing_workspace_controls where user_id=_user for update;
 if c.status<>'active' then return false;end if;
 if not exists(select 1 from public.writing_workspace_devices where user_id=_user and fingerprint=_device) then
  select count(*) into n from public.writing_workspace_devices where user_id=_user;
  if n>=c.device_limit then
   update public.writing_workspace_controls set status='suspended',updated_at=now() where user_id=_user;
   return false;
  end if;
  insert into public.writing_workspace_devices(user_id,fingerprint) values(_user,_device);
 end if;
 update public.writing_workspace_devices set last_seen_at=now() where user_id=_user and fingerprint=_device;
 return true;
end $$;
create or replace function public.writing_workspace_save_draft(_user uuid,_device text,_id uuid,_title text,_body text,_revision integer)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare c public.writing_workspace_controls; d public.writing_workspace_drafts;
begin
 select * into c from public.writing_workspace_controls where user_id=_user for update;
 if not found or c.status<>'active' or not exists(select 1 from public.writing_workspace_devices where user_id=_user and fingerprint=_device) then return jsonb_build_object('ok',false,'code','access_unavailable');end if;
 if _revision=0 then
  insert into public.writing_workspace_drafts(id,user_id,title,body) values(_id,_user,_title,_body) on conflict do nothing returning * into d;
 else
  update public.writing_workspace_drafts set title=_title,body=_body,revision=revision+1,updated_at=now()
  where id=_id and user_id=_user and revision=_revision returning * into d;
 end if;
 if d.id is null then return jsonb_build_object('ok',false,'code','conflict');end if;
 return jsonb_build_object('ok',true,'draft',to_jsonb(d)-'user_id');
end $$;
create or replace function public.writing_workspace_reset_devices(_user uuid)
returns void language plpgsql security invoker set search_path=public as $$
begin
 insert into public.writing_workspace_controls(user_id) values(_user) on conflict do nothing;
 perform 1 from public.writing_workspace_controls where user_id=_user for update;
 delete from public.writing_workspace_devices where user_id=_user;
 update public.writing_workspace_controls set status='active',updated_at=now() where user_id=_user;
end $$;
create or replace function public.writing_workspace_set_controls(_user uuid,_limit integer,_daily integer,_status text)
returns void language plpgsql security invoker set search_path=public as $$
declare n integer;
begin
 insert into public.writing_workspace_controls(user_id) values(_user) on conflict do nothing;
 perform 1 from public.writing_workspace_controls where user_id=_user for update;
 select count(*) into n from public.writing_workspace_devices where user_id=_user;
 update public.writing_workspace_controls set device_limit=_limit,daily_processing_limit=_daily,status=case when n>_limit then 'suspended' else _status end,updated_at=now() where user_id=_user;
end $$;
revoke execute on function public.writing_workspace_register_device(uuid,text),public.writing_workspace_save_draft(uuid,text,uuid,text,text,integer),public.writing_workspace_reset_devices(uuid),public.writing_workspace_set_controls(uuid,integer,integer,text) from public,anon,authenticated;
grant execute on function public.writing_workspace_register_device(uuid,text),public.writing_workspace_save_draft(uuid,text,uuid,text,text,integer),public.writing_workspace_reset_devices(uuid),public.writing_workspace_set_controls(uuid,integer,integer,text) to service_role;
