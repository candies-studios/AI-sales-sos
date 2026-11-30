-- =====================================================================
-- Lead Sourcing · Row Level Security + server-side functions
-- Security model:
--  * Every org-scoped table: members can read; members can write the
--    tables users edit directly; destructive deletes need owner/admin.
--  * Ledger-like tables (credits, credit tx, audit logs, job results,
--    provider logs) have NO insert/update/delete policies: only the
--    service role (Edge Functions) can write them.
--  * Platform tables (providers, credit costs, plans, geography) are
--    readable by authenticated users, writable by platform admins.
--  * provider_connections is visible to platform admins only.
-- =====================================================================

-- Enable RLS everywhere ------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'organizations','organization_members','platform_admins',
    'geographic_countries','geographic_states','geographic_cities','geographic_localities','industries',
    'sourcing_providers','provider_connections','provider_request_logs',
    'saved_searches','sourcing_campaigns','sourcing_searches','sourcing_jobs','sourcing_job_results',
    'prospect_companies','prospect_contacts','prospect_sources','prospect_enrichment','prospect_verifications',
    'scoring_profiles','prospect_scores','prospect_tags','prospect_tag_links','prospect_change_history',
    'sourcing_credit_costs','sourcing_plans','sourcing_credits','sourcing_credit_transactions',
    'outreach_drafts','suppression_list','consent_records','outreach_frequency_rules','sourcing_audit_logs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Tenancy tables (policies only created if they don't exist; adapt if you already have them)
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'organizations' and policyname = 'ls_org_member_read') then
    create policy ls_org_member_read on public.organizations for select to authenticated
      using (public.ls_is_member(id) or public.ls_is_platform_admin());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'organization_members' and policyname = 'ls_members_read') then
    create policy ls_members_read on public.organization_members for select to authenticated
      using (public.ls_is_member(organization_id) or public.ls_is_platform_admin());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'platform_admins' and policyname = 'ls_platform_admins_self') then
    create policy ls_platform_admins_self on public.platform_admins for select to authenticated
      using (user_id = auth.uid());
  end if;
end $$;

-- Platform reference tables --------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['geographic_countries','geographic_states','geographic_cities','geographic_localities',
                           'sourcing_providers','sourcing_credit_costs','sourcing_plans'] loop
    execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_read', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.ls_is_platform_admin()) with check (public.ls_is_platform_admin())', t || '_admin_write', t);
  end loop;
end $$;

-- Never expose provider secrets config to normal users: hide terms/config columns? Config holds no secrets by design.
create policy provider_connections_admin on public.provider_connections for all to authenticated
  using (public.ls_is_platform_admin()) with check (public.ls_is_platform_admin());

create policy provider_request_logs_read on public.provider_request_logs for select to authenticated
  using (public.ls_is_platform_admin() or (organization_id is not null and public.ls_has_role(organization_id, array['owner','admin'])));

-- Industries: global rows readable by all, custom rows by members; members can add custom
create policy industries_read on public.industries for select to authenticated
  using (organization_id is null or public.ls_is_member(organization_id));
create policy industries_insert_custom on public.industries for insert to authenticated
  with check (organization_id is not null and public.ls_is_member(organization_id));
create policy industries_update_custom on public.industries for update to authenticated
  using (organization_id is not null and public.ls_has_role(organization_id, array['owner','admin','manager']))
  with check (organization_id is not null and public.ls_has_role(organization_id, array['owner','admin','manager']));
create policy industries_delete_custom on public.industries for delete to authenticated
  using (organization_id is not null and public.ls_has_role(organization_id, array['owner','admin']));
create policy industries_admin_global on public.industries for all to authenticated
  using (organization_id is null and public.ls_is_platform_admin())
  with check (organization_id is null and public.ls_is_platform_admin());

-- User-editable org tables: read/insert/update by members, delete by owner/admin
do $$
declare t text;
begin
  foreach t in array array['saved_searches','sourcing_campaigns','prospect_companies','prospect_contacts',
                           'scoring_profiles','prospect_tags','prospect_tag_links','outreach_drafts',
                           'suppression_list','consent_records','outreach_frequency_rules'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.ls_is_member(organization_id))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.ls_is_member(organization_id))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.ls_is_member(organization_id)) with check (public.ls_is_member(organization_id))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.ls_has_role(organization_id, array[''owner'',''admin'']))', t || '_delete', t);
  end loop;
end $$;

-- Suppression entries must not be removable by plain members (an opt-out must stick)
drop policy suppression_list_update on public.suppression_list;

-- Server-written org tables: members read only
do $$
declare t text;
begin
  foreach t in array array['sourcing_searches','sourcing_jobs','sourcing_job_results','prospect_sources',
                           'prospect_enrichment','prospect_verifications','prospect_scores',
                           'prospect_change_history','sourcing_credits','sourcing_credit_transactions'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.ls_is_member(organization_id) or public.ls_is_platform_admin())', t || '_select', t);
  end loop;
end $$;

create policy sourcing_audit_logs_select on public.sourcing_audit_logs for select to authenticated
  using (public.ls_is_platform_admin() or (organization_id is not null and public.ls_has_role(organization_id, array['owner','admin'])));

-- =====================================================================
-- Credits: atomic, idempotent consumption (service role only)
-- =====================================================================
create or replace function public.ls_consume_credits(
  p_org uuid,
  p_action text,
  p_quantity int,
  p_idempotency_key text,
  p_user uuid default null,
  p_reference_type text default null,
  p_reference_id uuid default null,
  p_metadata jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cost int;
  v_amount int;
  v_row public.sourcing_credits%rowtype;
  v_existing public.sourcing_credit_transactions%rowtype;
  v_total int;
begin
  if p_quantity is null or p_quantity < 1 then
    raise exception 'invalid quantity' using errcode = '22023';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) < 8 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  select * into v_existing from public.sourcing_credit_transactions
   where organization_id = p_org and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('ok', true, 'replayed', true, 'transaction_id', v_existing.id,
                              'charged', -v_existing.amount, 'balance', v_existing.balance_after);
  end if;

  select credits into v_cost from public.sourcing_credit_costs where action = p_action;
  if v_cost is null then
    raise exception 'unknown credit action %', p_action using errcode = '22023';
  end if;
  v_amount := v_cost * p_quantity;

  select * into v_row from public.sourcing_credits where organization_id = p_org for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_credit_account', 'required', v_amount);
  end if;

  v_total := v_row.balance + v_row.purchased_balance;
  if v_total < v_amount then
    return jsonb_build_object('ok', false, 'error', 'insufficient_credits', 'required', v_amount, 'balance', v_total);
  end if;

  -- spend monthly allocation first, then purchased credits
  if v_row.balance >= v_amount then
    v_row.balance := v_row.balance - v_amount;
  else
    v_row.purchased_balance := v_row.purchased_balance - (v_amount - v_row.balance);
    v_row.balance := 0;
  end if;

  update public.sourcing_credits
     set balance = v_row.balance, purchased_balance = v_row.purchased_balance
   where id = v_row.id;

  insert into public.sourcing_credit_transactions
    (organization_id, user_id, kind, action, quantity, amount, balance_after, idempotency_key, reference_type, reference_id, metadata)
  values
    (p_org, p_user, 'debit', p_action, p_quantity, -v_amount, v_row.balance + v_row.purchased_balance,
     p_idempotency_key, p_reference_type, p_reference_id, coalesce(p_metadata, '{}'::jsonb))
  returning * into v_existing;

  return jsonb_build_object('ok', true, 'replayed', false, 'transaction_id', v_existing.id,
                            'charged', v_amount, 'balance', v_existing.balance_after,
                            'low_balance', v_existing.balance_after <= v_row.low_balance_threshold);
end $$;

-- Refund a debit (used when the paid operation failed and the action is not charge_on_failure)
create or replace function public.ls_refund_credits(p_org uuid, p_idempotency_key text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_tx public.sourcing_credit_transactions%rowtype;
  v_row public.sourcing_credits%rowtype;
begin
  select * into v_tx from public.sourcing_credit_transactions
   where organization_id = p_org and idempotency_key = p_idempotency_key and kind = 'debit';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if exists (select 1 from public.sourcing_credit_transactions
              where organization_id = p_org and idempotency_key = 'refund:' || p_idempotency_key) then
    return jsonb_build_object('ok', true, 'replayed', true);
  end if;

  select * into v_row from public.sourcing_credits where organization_id = p_org for update;
  update public.sourcing_credits set balance = balance + (-v_tx.amount) where id = v_row.id
    returning * into v_row;

  insert into public.sourcing_credit_transactions
    (organization_id, user_id, kind, action, quantity, amount, balance_after, idempotency_key, reference_type, reference_id, note)
  values (p_org, v_tx.user_id, 'refund', v_tx.action, v_tx.quantity, -v_tx.amount,
          v_row.balance + v_row.purchased_balance, 'refund:' || p_idempotency_key,
          v_tx.reference_type, v_tx.reference_id, p_note);
  return jsonb_build_object('ok', true, 'refunded', -v_tx.amount);
end $$;

-- Admin adjustment / purchases / allocations
create or replace function public.ls_adjust_credits(
  p_org uuid, p_kind text, p_amount int, p_note text, p_actor uuid, p_idempotency_key text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_row public.sourcing_credits%rowtype;
begin
  if p_kind not in ('allocation','purchase','adjustment','expiry') then
    raise exception 'invalid kind';
  end if;
  insert into public.sourcing_credits (organization_id) values (p_org) on conflict (organization_id) do nothing;
  select * into v_row from public.sourcing_credits where organization_id = p_org for update;

  if p_idempotency_key is not null and exists (
    select 1 from public.sourcing_credit_transactions where organization_id = p_org and idempotency_key = p_idempotency_key) then
    return jsonb_build_object('ok', true, 'replayed', true);
  end if;

  if p_kind = 'purchase' then
    v_row.purchased_balance := v_row.purchased_balance + p_amount;
  elsif p_kind = 'allocation' then
    v_row.balance := p_amount; -- monthly allocation resets the monthly bucket
  else
    v_row.balance := greatest(0, v_row.balance + p_amount);
  end if;

  update public.sourcing_credits set balance = v_row.balance, purchased_balance = v_row.purchased_balance,
         low_balance_alerted_at = null where id = v_row.id;

  insert into public.sourcing_credit_transactions
    (organization_id, user_id, kind, amount, balance_after, idempotency_key, note)
  values (p_org, p_actor, p_kind, p_amount, v_row.balance + v_row.purchased_balance, p_idempotency_key, p_note);
  return jsonb_build_object('ok', true, 'balance', v_row.balance + v_row.purchased_balance);
end $$;

-- Monthly reset (called by cron)
create or replace function public.ls_reset_monthly_credits()
returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select * from public.sourcing_credits where period_end <= now() for update loop
    perform public.ls_adjust_credits(r.organization_id, 'allocation', r.monthly_allocation,
      'Monthly allocation', null, 'alloc:' || r.organization_id || ':' || to_char(r.period_end, 'YYYY-MM'));
    update public.sourcing_credits
       set period_start = date_trunc('month', now()),
           period_end = date_trunc('month', now()) + interval '1 month'
     where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- =====================================================================
-- Job queue: claim the next runnable job (skip locked => many workers OK)
-- =====================================================================
create or replace function public.ls_claim_sourcing_job(p_worker text, p_lease_seconds int default 300)
returns public.sourcing_jobs language plpgsql security definer set search_path = public as $$
declare v_job public.sourcing_jobs;
begin
  select * into v_job from public.sourcing_jobs
   where status in ('queued','running')
     and (locked_at is null or locked_at < now() - make_interval(secs => p_lease_seconds))
   order by created_at
   limit 1
   for update skip locked;
  if not found then return null; end if;

  update public.sourcing_jobs
     set locked_at = now(), locked_by = p_worker, status = 'running',
         started_at = coalesce(started_at, now())
   where id = v_job.id
  returning * into v_job;
  return v_job;
end $$;

-- =====================================================================
-- Analytics (runs with caller's RLS because it is SECURITY INVOKER)
-- =====================================================================
create or replace function public.ls_sourcing_analytics(p_org uuid, p_from timestamptz default now() - interval '30 days')
returns jsonb language sql stable security invoker set search_path = public as $$
  with c as (select * from public.prospect_companies where organization_id = p_org and archived_at is null and discovery_date >= p_from),
       ct as (select * from public.prospect_contacts where organization_id = p_org and archived_at is null and created_at >= p_from),
       jr as (select * from public.sourcing_job_results where organization_id = p_org and created_at >= p_from),
       en as (select * from public.prospect_enrichment where organization_id = p_org and created_at >= p_from),
       pl as (select * from public.provider_request_logs where organization_id = p_org and created_at >= p_from)
  select jsonb_build_object(
    'companies', (select count(*) from c),
    'contacts', (select count(*) from ct),
    'by_country', coalesce((select jsonb_object_agg(k, v) from (select coalesce(country_iso2,'??') k, count(*) v from c group by 1) x), '{}'::jsonb),
    'by_city', coalesce((select jsonb_agg(jsonb_build_object('city', k, 'count', v)) from (select coalesce(city,'Unknown') k, count(*) v from c group by 1 order by 2 desc limit 15) x), '[]'::jsonb),
    'by_industry', coalesce((select jsonb_agg(jsonb_build_object('industry', k, 'count', v)) from (select coalesce(industry,'Unclassified') k, count(*) v from c group by 1 order by 2 desc limit 15) x), '[]'::jsonb),
    'by_provider', coalesce((select jsonb_object_agg(k, v) from (select coalesce(primary_source,'unknown') k, count(*) v from c group by 1) x), '{}'::jsonb),
    'verified_emails', (select count(*) from ct where email_status = 'verified') + (select count(*) from c where email_status = 'verified'),
    'verified_phones', (select count(*) from ct where phone_status = 'verified') + (select count(*) from c where phone_status = 'verified'),
    'high_fit', (select count(*) from public.prospect_scores s join c on c.id = s.company_id where s.category = 'high_fit'),
    'duplicate_pct', (select case when count(*) = 0 then 0 else round(100.0 * count(*) filter (where outcome = 'duplicate_skipped') / count(*), 1) end from jr),
    'enrichment_success_pct', (select case when count(*) = 0 then 0 else round(100.0 * count(*) filter (where status = 'completed') / count(*), 1) end from en),
    'crm_transfer_pct', (select case when count(*) = 0 then 0 else round(100.0 * count(*) filter (where crm_transferred_at is not null) / count(*), 1) end from c),
    'provider_cost', (select coalesce(sum(cost), 0) from pl),
    'cost_per_prospect', (select case when (select count(*) from c) = 0 then 0 else round((select coalesce(sum(cost),0) from pl) / (select count(*) from c), 4) end),
    'cost_per_verified', (select case when (select count(*) from ct where email_status = 'verified') = 0 then null else round((select coalesce(sum(cost),0) from pl) / (select count(*) from ct where email_status = 'verified'), 4) end),
    'campaigns', coalesce((select jsonb_agg(jsonb_build_object('id', sc.id, 'name', sc.name,
        'companies', (select count(*) from c where c.campaign_id = sc.id),
        'high_fit', (select count(*) from public.prospect_scores s join c on c.id = s.company_id where c.campaign_id = sc.id and s.category = 'high_fit'),
        'in_crm', (select count(*) from c where c.campaign_id = sc.id and c.crm_transferred_at is not null)))
      from public.sourcing_campaigns sc where sc.organization_id = p_org and sc.status <> 'archived'), '[]'::jsonb)
  );
$$;

-- Lock down: service-role-only functions
revoke all on function public.ls_consume_credits(uuid,text,int,text,uuid,text,uuid,jsonb) from public, anon, authenticated;
revoke all on function public.ls_refund_credits(uuid,text,text) from public, anon, authenticated;
revoke all on function public.ls_adjust_credits(uuid,text,int,text,uuid,text) from public, anon, authenticated;
revoke all on function public.ls_reset_monthly_credits() from public, anon, authenticated;
revoke all on function public.ls_claim_sourcing_job(text,int) from public, anon, authenticated;
grant execute on function public.ls_sourcing_analytics(uuid,timestamptz) to authenticated;

-- Make realtime job progress available
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.sourcing_jobs;
  end if;
end $$;
