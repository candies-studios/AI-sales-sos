-- =====================================================================
-- Scheduled jobs (pg_cron + pg_net). Requires two Vault secrets:
--   select vault.create_secret('https://<project-ref>.supabase.co', 'ls_project_url');
--   select vault.create_secret('<random long string>', 'ls_worker_secret');
-- The same worker secret must be set as Edge Function secret LS_WORKER_SECRET.
-- If pg_cron / pg_net are not enabled on your project, enable them in
-- Dashboard → Database → Extensions first; this migration is skipped otherwise.
-- =====================================================================
do $outer$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions where name = 'pg_net') then
    raise notice 'pg_cron/pg_net not available — skipping lead sourcing cron setup';
    return;
  end if;

  create extension if not exists pg_cron;
  create extension if not exists pg_net;

  -- Bulk sourcing worker: every minute, process one batch per running job
  perform cron.schedule('ls-sourcing-worker', '* * * * *', $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'ls_project_url') || '/functions/v1/ls-job-worker',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'ls_worker_secret')),
      body := '{"max_jobs": 3}'::jsonb,
      timeout_milliseconds := 55000);
  $job$);

  -- Monthly credit reset (00:05 UTC on the 1st)
  perform cron.schedule('ls-monthly-credits', '5 0 1 * *', $job$ select public.ls_reset_monthly_credits(); $job$);

  -- Data retention: purge raw provider payloads older than 180 days (keeps provenance rows)
  perform cron.schedule('ls-raw-retention', '30 1 * * *', $job$
    update public.prospect_sources set raw = null where raw is not null and fetched_at < now() - interval '180 days';
    update public.sourcing_searches set results = null where results is not null and results_expire_at < now();
  $job$);
end
$outer$;
