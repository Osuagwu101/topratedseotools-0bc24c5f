-- Account 1 is the default ChatGPT account for everyone (owner request, 25 Dec 2026).
-- Removes the rule that reserved it for one user. Already applied to production.
drop trigger if exists reserve_chatgpt_account_one on public.chatgpt_user_controls;
drop function if exists public.chatgpt_reserved_account_insert();
alter table public.chatgpt_user_controls drop constraint if exists chatgpt_account_one_reserved;
alter table public.chatgpt_user_controls alter column provider_account_key set default 'account_1';
