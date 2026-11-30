-- Tool-specific device registration only. Phrasly and existing history tables are untouched.
create table if not exists public.oneclick_device_controls (
 tool_slug text not null check (tool_slug in ('claude','grammarly')),
 user_id uuid not null references auth.users(id) on delete cascade,
 device_limit integer not null default 2 check (device_limit between 1 and 10),
 status text not null default 'active' check (status in ('active','suspended')),
 updated_at timestamptz not null default now(),
 primary key(tool_slug,user_id)
);
create table if not exists public.oneclick_registered_devices (
 tool_slug text not null, user_id uuid not null, device_fingerprint text not null check(device_fingerprint ~ '^[a-f0-9]{32}$'),
 first_seen_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
 primary key(tool_slug,user_id,device_fingerprint),
 foreign key(tool_slug,user_id) references public.oneclick_device_controls(tool_slug,user_id) on delete cascade
);
create table if not exists public.oneclick_device_sessions (
 tool_slug text not null, session_id uuid not null, user_id uuid not null, device_fingerprint text not null,
 primary key(tool_slug,session_id),
 foreign key(tool_slug,user_id,device_fingerprint) references public.oneclick_registered_devices(tool_slug,user_id,device_fingerprint) on delete cascade
);
alter table public.oneclick_device_controls enable row level security;
alter table public.oneclick_registered_devices enable row level security;
alter table public.oneclick_device_sessions enable row level security;
revoke all on public.oneclick_device_controls,public.oneclick_registered_devices,public.oneclick_device_sessions from anon,authenticated;
grant all on public.oneclick_device_controls,public.oneclick_registered_devices,public.oneclick_device_sessions to service_role;

create or replace function public.register_oneclick_device(_tool text,_user_id uuid,_fingerprint text,_session_id uuid)
returns boolean language plpgsql security invoker set search_path=public as $$
declare c public.oneclick_device_controls; n integer; bound public.oneclick_device_sessions; valid_session boolean;
begin
 if _tool not in ('claude','grammarly') or _fingerprint is null or _fingerprint !~ '^[a-f0-9]{32}$' or _session_id is null then return false; end if;
 -- The session must already belong to this user and be active or an unexpired launch ticket.
 execute format('select exists(select 1 from public.%I where id=$1 and user_id=$2 and status in (''issued'',''active'') and expires_at>now())',_tool||'_proxy_sessions')
 into valid_session using _session_id,_user_id;
 if not valid_session then return false; end if;
 insert into public.oneclick_device_controls(tool_slug,user_id) values(_tool,_user_id) on conflict do nothing;
 select * into c from public.oneclick_device_controls where tool_slug=_tool and user_id=_user_id for update;
 if c.status <> 'active' then return false; end if;
 select * into bound from public.oneclick_device_sessions where tool_slug=_tool and session_id=_session_id;
 if found and (bound.user_id<>_user_id or bound.device_fingerprint<>_fingerprint) then return false; end if;
 if not exists(select 1 from public.oneclick_registered_devices where tool_slug=_tool and user_id=_user_id and device_fingerprint=_fingerprint) then
   select count(*) into n from public.oneclick_registered_devices where tool_slug=_tool and user_id=_user_id;
   if n >= c.device_limit then
     update public.oneclick_device_controls set status='suspended',updated_at=now() where tool_slug=_tool and user_id=_user_id;
     execute format('update public.%I set status=''revoked'' where user_id=$1 and status in (''issued'',''active'')',_tool||'_proxy_sessions') using _user_id;
     return false;
   end if;
   insert into public.oneclick_registered_devices(tool_slug,user_id,device_fingerprint) values(_tool,_user_id,_fingerprint);
 end if;
 update public.oneclick_registered_devices set last_seen_at=now() where tool_slug=_tool and user_id=_user_id and device_fingerprint=_fingerprint;
 insert into public.oneclick_device_sessions(tool_slug,session_id,user_id,device_fingerprint) values(_tool,_session_id,_user_id,_fingerprint) on conflict do nothing;
 return true;
end $$;
revoke all on function public.register_oneclick_device(text,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.register_oneclick_device(text,uuid,text,uuid) to service_role;

create or replace function public.reset_oneclick_tool_devices(_tool text,_user_id uuid)
returns void language plpgsql security invoker set search_path=public as $$
begin
 if _tool not in ('chatgpt','stealthwriter','quillbot','claude','grammarly') then raise exception 'Unsupported tool'; end if;
 if _tool in ('claude','grammarly') then
   insert into public.oneclick_device_controls(tool_slug,user_id) values(_tool,_user_id) on conflict do nothing;
   perform 1 from public.oneclick_device_controls where tool_slug=_tool and user_id=_user_id for update;
   delete from public.oneclick_registered_devices where tool_slug=_tool and user_id=_user_id;
   update public.oneclick_device_controls set status='active',updated_at=now() where tool_slug=_tool and user_id=_user_id;
 else
   execute format('select 1 from public.%I where user_id=$1 for update',_tool||'_user_controls') using _user_id;
   execute format('delete from public.%I where user_id=$1',_tool||'_devices') using _user_id;
   if _tool='quillbot' then
     update public.quillbot_user_controls set status='active',updated_at=now() where user_id=_user_id;
   else
     execute format('update public.%I set status=''active'',suspended_reason=null,suspended_at=null,updated_at=now() where user_id=$1',_tool||'_user_controls') using _user_id;
   end if;
 end if;
 execute format('update public.%I set status=''revoked'' where user_id=$1 and status in (''issued'',''active'')',_tool||'_proxy_sessions') using _user_id;
end $$;
revoke all on function public.reset_oneclick_tool_devices(text,uuid) from public,anon,authenticated;
grant execute on function public.reset_oneclick_tool_devices(text,uuid) to service_role;
