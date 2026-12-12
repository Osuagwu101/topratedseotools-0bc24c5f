alter table public.turnitin_jobs
  add column turnsdetect_similarity_version text,
  add constraint turnitin_jobs_turnsdetect_similarity_version_check check (
    turnsdetect_similarity_version is null or (
      turnsdetect_similarity_version in ('classic', 'new')
      and upstream_provider = 'turnsdetect'
      and report_format is not distinct from 'turnitin_similarity'
    )
  );
