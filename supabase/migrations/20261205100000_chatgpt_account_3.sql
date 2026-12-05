-- ChatGPT: allow a third upstream account (account_3). Same rules as account_2 (must be verified before use).
begin;
alter table public.chatgpt_provider_accounts drop constraint if exists chatgpt_provider_accounts_account_key_check;
alter table public.chatgpt_provider_accounts add constraint chatgpt_provider_accounts_account_key_check check (account_key in ('account_1','account_2','account_3'));
alter table public.chatgpt_history_links drop constraint if exists chatgpt_history_links_provider_account_key_check;
alter table public.chatgpt_history_links add constraint chatgpt_history_links_provider_account_key_check check (provider_account_key in ('account_1','account_2','account_3'));
alter table public.chatgpt_history_backup_issues drop constraint if exists chatgpt_history_backup_issues_provider_account_key_check;
alter table public.chatgpt_history_backup_issues add constraint chatgpt_history_backup_issues_provider_account_key_check check (provider_account_key in ('account_1','account_2','account_3'));
alter table public.chatgpt_project_grants drop constraint if exists chatgpt_project_grants_provider_account_key_check;
alter table public.chatgpt_project_grants add constraint chatgpt_project_grants_provider_account_key_check check (provider_account_key in ('account_1','account_2','account_3'));
alter table public.chatgpt_project_conversations drop constraint if exists chatgpt_project_conversations_provider_account_key_check;
alter table public.chatgpt_project_conversations add constraint chatgpt_project_conversations_provider_account_key_check check (provider_account_key in ('account_1','account_2','account_3'));
insert into public.chatgpt_provider_accounts(account_key) values ('account_3') on conflict do nothing;
commit;
