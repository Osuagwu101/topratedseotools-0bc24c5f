-- New ChatGPT writers start on Account 1 while its login works. Admin saves set updated_at, so manual choices are kept.
-- Already applied to production on 24 Dec 2026.
create or replace function public.chatgpt_new_writer_account_1()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.updated_at = transaction_timestamp()
     and exists (select 1 from public.chatgpt_provider_accounts where account_key = 'account_1' and status = 'stored')
     and coalesce((select s.last_error_code from public.chatgpt_proxy_sessions s
           join public.chatgpt_provider_accounts a on a.account_key = s.provider_account_key
          where a.account_key = 'account_1' and s.diagnostic_updated_at > a.updated_at
          order by s.diagnostic_updated_at desc limit 1), '') <> 'upstream_401'
  then
    new.provider_account_key := 'account_1';
  end if;
  return new;
end $$;
create or replace trigger chatgpt_new_writer_account_1 before insert on public.chatgpt_user_controls
for each row execute function public.chatgpt_new_writer_account_1();
