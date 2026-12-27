alter table public.turnitin_jobs
  drop constraint turnitin_jobs_upstream_provider_check,
  add constraint turnitin_jobs_upstream_provider_check
    check (upstream_provider in ('originality_report', 'turnsdetect', 'turnsdetect_api'));

alter table public.turnitin_routing_settings
  drop constraint turnitin_routing_settings_provider_check,
  add constraint turnitin_routing_settings_provider_check
    check (provider in ('originality_report', 'turnsdetect', 'turnsdetect_api'));

alter table public.turnitin_jobs
  drop constraint turnitin_jobs_turnsdetect_similarity_version_check,
  add constraint turnitin_jobs_turnsdetect_similarity_version_check check (
    turnsdetect_similarity_version is null or (
      turnsdetect_similarity_version in ('classic', 'new')
      and upstream_provider in ('turnsdetect', 'turnsdetect_api')
      and report_format is not distinct from 'turnitin_similarity'
    )
  );

create or replace function public.turnitin_guard_similarity_billing()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.similarity_billing is distinct from old.similarity_billing then
      raise exception 'TURNITIN_BILLING_POOL_IMMUTABLE';
    end if;
    return new;
  end if;

  if (new.upstream_provider in ('turnsdetect', 'turnsdetect_api') and new.report_format is not distinct from 'turnitin_similarity')
      is distinct from new.similarity_billing
      and not (
        not new.similarity_billing
        and new.upstream_provider in ('turnsdetect', 'turnsdetect_api')
        and new.report_format is not distinct from 'turnitin_similarity'
        and coalesce(new.word_count > 30000, false)
      ) then
    raise exception 'TURNITIN_SIMILARITY_BILLING_REQUIRED';
  end if;
  if new.similarity_billing and (
    new.billing_mode is distinct from 'prepaid' or not exists (
      select 1 from public.turnitin_similarity_accounts
      where user_id = new.user_id and enabled
    )
  ) then
    raise exception 'TURNITIN_SIMILARITY_ACCESS_REQUIRED';
  end if;
  return new;
end;
$$;
