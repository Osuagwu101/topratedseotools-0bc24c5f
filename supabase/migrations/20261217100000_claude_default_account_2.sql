-- New Claude users default to Account 2 (Account 1 is signed out).
alter table public.claude_user_controls alter column provider_account_key set default 'account_2';
