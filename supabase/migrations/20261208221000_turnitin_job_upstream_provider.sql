alter table public.turnitin_jobs
  add column upstream_provider text not null default 'originality_report'
  check (upstream_provider in ('originality_report', 'turnsdetect'));

comment on column public.turnitin_jobs.upstream_provider is
  'Provider assigned when the job is created. Provider changes apply to new jobs only.';
