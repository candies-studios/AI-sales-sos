-- =====================================================================
-- Cross-tenant isolation + credit ledger tests.
-- Run against a LOCAL/STAGING database only (it creates fixtures and rolls back):
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_isolation_test.sql
-- Every check raises an exception on failure; success prints "ALL LEAD SOURCING RLS TESTS PASSED".
-- =====================================================================
begin;

-- Fixtures ------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'alice@org-a.test'),
  ('00000000-0000-0000-0000-0000000000b1', 'bob@org-b.test'),
  ('00000000-0000-0000-0000-0000000000a2', 'amy-member@org-a.test');
insert into public.organizations (id, name) values
  ('0a000000-0000-0000-0000-000000000000', 'Org A'),
  ('0b000000-0000-0000-0000-000000000000', 'Org B');
insert into public.organization_members (organization_id, user_id, role) values
  ('0a000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-0000000000a1', 'owner'),
  ('0a000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-0000000000a2', 'member'),
  ('0b000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-0000000000b1', 'owner');
insert into public.prospect_companies (id, organization_id, name, domain, city, country_iso2) values
  ('c0a00000-0000-0000-0000-000000000001', '0a000000-0000-0000-0000-000000000000', 'Vashi Realty Pvt Ltd', 'vashirealty.in', 'Navi Mumbai', 'IN'),
  ('c0b00000-0000-0000-0000-000000000001', '0b000000-0000-0000-0000-000000000000', 'Dubai Homes LLC', 'dubaihomes.ae', 'Dubai', 'AE');
insert into public.sourcing_credits (organization_id, balance, monthly_allocation) values
  ('0a000000-0000-0000-0000-000000000000', 10, 10),
  ('0b000000-0000-0000-0000-000000000000', 10, 10);

-- Helper to impersonate a user the way PostgREST does
create or replace function pg_temp.act_as(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

-- 1. Alice sees only Org A data ------------------------------------------
select pg_temp.act_as('00000000-0000-0000-0000-0000000000a1');
do $$ begin
  if (select count(*) from public.prospect_companies) <> 1 then raise exception 'FAIL 1a: Alice sees % companies', (select count(*) from public.prospect_companies); end if;
  if exists (select 1 from public.prospect_companies where organization_id = '0b000000-0000-0000-0000-000000000000') then raise exception 'FAIL 1b: Alice sees Org B'; end if;
  if (select count(*) from public.prospects) <> 1 then raise exception 'FAIL 1c: prospects view leaks rows'; end if;
end $$;

-- 2. Alice cannot write into Org B -----------------------------------------
do $$ begin
  begin
    insert into public.prospect_companies (organization_id, name) values ('0b000000-0000-0000-0000-000000000000', 'Injected');
    raise exception 'FAIL 2a: cross-tenant insert allowed';
  exception when insufficient_privilege then null; end;
  update public.prospect_companies set name = 'Hacked' where id = 'c0b00000-0000-0000-0000-000000000001';
  if found then raise exception 'FAIL 2b: cross-tenant update affected rows'; end if;
end $$;

-- 3. Users cannot touch the credit ledger directly --------------------------
do $$ begin
  update public.sourcing_credits set balance = 999999;
  if found then raise exception 'FAIL 3a: user could change credit balance'; end if;
  begin
    insert into public.sourcing_credit_transactions (organization_id, kind, amount, balance_after) values ('0a000000-0000-0000-0000-000000000000', 'purchase', 1000, 1000);
    raise exception 'FAIL 3b: user could insert ledger rows';
  exception when insufficient_privilege then null; end;
  begin
    perform public.ls_consume_credits('0a000000-0000-0000-0000-000000000000', 'company_discovery', 1, 'idem-user-0001');
    raise exception 'FAIL 3c: user could call ls_consume_credits';
  exception when insufficient_privilege then null; end;
end $$;

-- 4. Provider connections invisible to non-admins ----------------------------
do $$ begin
  if exists (select 1 from public.provider_connections) then raise exception 'FAIL 4: provider_connections visible to tenant user'; end if;
end $$;

-- 5. Members cannot delete; suppression entries cannot be edited by members --
select pg_temp.act_as('00000000-0000-0000-0000-0000000000a2');
do $$ begin
  delete from public.prospect_companies where id = 'c0a00000-0000-0000-0000-000000000001';
  if found then raise exception 'FAIL 5a: member could delete'; end if;
  insert into public.suppression_list (organization_id, channel, value) values ('0a000000-0000-0000-0000-000000000000', 'email', 'optout@example.com');
  update public.suppression_list set value = 'changed@example.com' where value = 'optout@example.com';
  if found then raise exception 'FAIL 5b: member could edit a suppression entry'; end if;
end $$;

-- 6. Bob sees only Org B -------------------------------------------------------
select pg_temp.act_as('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  if (select count(*) from public.prospect_companies) <> 1 or not exists (select 1 from public.prospect_companies where name = 'Dubai Homes LLC') then
    raise exception 'FAIL 6: Bob isolation broken';
  end if;
  if exists (select 1 from public.suppression_list) then raise exception 'FAIL 6b: suppression list leaks across tenants'; end if;
end $$;

-- 7. Credit ledger: atomic, idempotent, no overdraft, refund ----------------------
reset role;
do $$
declare r jsonb;
begin
  r := public.ls_consume_credits('0a000000-0000-0000-0000-000000000000', 'company_discovery', 3, 'test-idem-0001');
  if not (r->>'ok')::boolean or (r->>'charged')::int <> 3 then raise exception 'FAIL 7a: %', r; end if;
  r := public.ls_consume_credits('0a000000-0000-0000-0000-000000000000', 'company_discovery', 3, 'test-idem-0001');
  if not (r->>'replayed')::boolean then raise exception 'FAIL 7b: idempotent replay charged twice: %', r; end if;
  if (select balance from public.sourcing_credits where organization_id = '0a000000-0000-0000-0000-000000000000') <> 7 then raise exception 'FAIL 7c: balance wrong'; end if;
  r := public.ls_consume_credits('0a000000-0000-0000-0000-000000000000', 'ai_research', 5, 'test-idem-0002');
  if (r->>'ok')::boolean then raise exception 'FAIL 7d: overdraft allowed'; end if;
  r := public.ls_refund_credits('0a000000-0000-0000-0000-000000000000', 'test-idem-0001', 'test');
  if (select balance from public.sourcing_credits where organization_id = '0a000000-0000-0000-0000-000000000000') <> 10 then raise exception 'FAIL 7e: refund wrong'; end if;
  r := public.ls_refund_credits('0a000000-0000-0000-0000-000000000000', 'test-idem-0001', 'test');
  if (select balance from public.sourcing_credits where organization_id = '0a000000-0000-0000-0000-000000000000') <> 10 then raise exception 'FAIL 7f: double refund'; end if;
end $$;

-- 8. Duplicate protection: same domain twice in one org is rejected ---------------
do $$ begin
  begin
    insert into public.prospect_companies (organization_id, name, domain) values ('0a000000-0000-0000-0000-000000000000', 'Vashi Realty', 'vashirealty.in');
    raise exception 'FAIL 8: duplicate domain accepted';
  exception when unique_violation then null; end;
  -- but the same domain in a different org is fine
  insert into public.prospect_companies (organization_id, name, domain) values ('0b000000-0000-0000-0000-000000000000', 'Vashi Realty', 'vashirealty.in');
  if public.ls_normalize_company_name('Vashi Realty Pvt. Ltd.') <> 'vashi realty' then raise exception 'FAIL 8b: name normaliser %', public.ls_normalize_company_name('Vashi Realty Pvt. Ltd.'); end if;
end $$;

do $$ begin raise notice 'ALL LEAD SOURCING RLS TESTS PASSED'; end $$;
rollback;
