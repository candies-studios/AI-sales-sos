-- =====================================================================
-- AI SalesOS · Lead Sourcing Engine · Core schema
-- ---------------------------------------------------------------------
-- Integration notes (READ BEFORE APPLYING TO AN EXISTING PROJECT):
--  * `organizations`, `organization_members` and `platform_admins` are
--    created only IF NOT EXISTS. If your app already has tenant tables
--    with different names/columns, edit the three helper functions
--    `ls_is_member`, `ls_has_role`, `ls_is_platform_admin` below — every
--    RLS policy in this module goes through them, nothing else changes.
--  * No existing CRM table is touched here. CRM transfer is done by the
--    `ls-crm-transfer` Edge Function through a mapping file.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;
create extension if not exists citext;

-- ---------------------------------------------------------------------
-- Tenancy (created only when missing)
-- ---------------------------------------------------------------------
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','manager','member')),
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Helper functions (single place to adapt to an existing tenancy model)
-- ---------------------------------------------------------------------
create or replace function public.ls_is_member(p_org uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = p_org and m.user_id = auth.uid()
  );
$$;

create or replace function public.ls_has_role(p_org uuid, p_roles text[])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = p_org and m.user_id = auth.uid() and m.role = any(p_roles)
  );
$$;

create or replace function public.ls_is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid());
$$;

create or replace function public.ls_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- Deterministic company-name normaliser used for duplicate detection.
create or replace function public.ls_normalize_company_name(p text)
returns text language sql immutable as $$
  select nullif(trim(regexp_replace(
    regexp_replace(
      lower(coalesce(p, '')),
      '\m(private|pvt|limited|ltd|llp|llc|inc|incorporated|corp|corporation|co|company|plc|gmbh|fze|fzco|fz llc|sa|sas|pte|pty|the)\M\.?',
      ' ', 'g'),
    '[^a-z0-9]+', ' ', 'g')), '');
$$;

create or replace function public.ls_normalize_domain(p text)
returns text language sql immutable as $$
  select nullif(
    regexp_replace(
      regexp_replace(lower(trim(coalesce(p, ''))), '^(https?://)?(www\.)?', ''),
      '[/?#].*$', ''),
    '');
$$;

-- ---------------------------------------------------------------------
-- Geography (global, read-only for users, managed by platform admins)
-- ---------------------------------------------------------------------
create table public.geographic_countries (
  id uuid primary key default gen_random_uuid(),
  iso2 char(2) not null unique,
  iso3 char(3),
  name text not null,
  phone_code text not null,
  currency text,
  default_timezone text,
  is_priority boolean not null default false,
  is_enabled boolean not null default true,
  sort_order int not null default 1000,
  compliance jsonb not null default '{}'::jsonb, -- e.g. {"regime":"DPDP","email_optout_required":true}
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.geographic_states (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references public.geographic_countries(id) on delete cascade,
  code text,
  name text not null,
  type text not null default 'state'
    check (type in ('state','union_territory','province','territory','emirate','region','county','other')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (country_id, name)
);

create table public.geographic_cities (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references public.geographic_countries(id) on delete cascade,
  state_id uuid references public.geographic_states(id) on delete cascade,
  name text not null,
  district text,
  latitude numeric(9,6),
  longitude numeric(9,6),
  is_priority boolean not null default false,
  metro_region text, -- e.g. 'Mumbai Metropolitan Region', 'Delhi NCR'
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique nulls not distinct (country_id, state_id, name)
);
create index geographic_cities_name_trgm on public.geographic_cities using gin (name gin_trgm_ops);
create index geographic_cities_country_idx on public.geographic_cities (country_id, is_priority desc, name);

create table public.geographic_localities (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references public.geographic_countries(id) on delete cascade,
  state_id uuid references public.geographic_states(id) on delete cascade,
  city_id uuid references public.geographic_cities(id) on delete cascade,
  name text not null,
  district text,
  postal_code text,
  locality_type text not null default 'general'
    check (locality_type in ('general','residential','commercial','industrial','business_hub','sez','it_park')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index geographic_localities_postal_idx on public.geographic_localities (country_id, postal_code);
create index geographic_localities_name_trgm on public.geographic_localities using gin (name gin_trgm_ops);
alter table public.geographic_localities add constraint geographic_localities_uniq unique nulls not distinct (country_id, postal_code, name);

-- ---------------------------------------------------------------------
-- Industries (global + organisation custom)
-- ---------------------------------------------------------------------
create table public.industries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade, -- null = global
  parent_id uuid references public.industries(id) on delete cascade,
  name text not null,
  slug text not null,
  keywords text[] not null default '{}',
  sort_order int not null default 1000,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index industries_slug_uniq on public.industries (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), slug);
create index industries_parent_idx on public.industries (parent_id);

-- ---------------------------------------------------------------------
-- Providers (platform level)
-- ---------------------------------------------------------------------
create table public.sourcing_providers (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,                     -- 'apollo', 'hunter', 'google_places', ...
  name text not null,
  capabilities text[] not null default '{}',    -- company_search, contact_search, contact_reveal, email_verify, phone_verify, domain_search
  is_active boolean not null default false,
  base_url text,
  secret_env_name text,                         -- name of Edge Function secret holding the API key (never the key itself)
  rate_limit_per_minute int not null default 60,
  monthly_request_quota int,
  cost_per_request numeric(12,6) not null default 0,
  cost_currency text not null default 'USD',
  supported_countries text[] not null default '{}', -- empty = all
  priority int not null default 100,            -- lower runs first
  config jsonb not null default '{}'::jsonb,    -- e.g. {"allow_content_storage": false}
  terms_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.provider_connections (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.sourcing_providers(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete cascade, -- null = platform-wide key
  status text not null default 'missing_credentials'
    check (status in ('connected','missing_credentials','error','disabled')),
  vault_secret_id uuid, -- optional: org BYO key stored in Supabase Vault
  last_checked_at timestamptz,
  last_error text,
  requests_this_month int not null default 0,
  cost_this_month numeric(14,6) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index provider_connections_uniq on public.provider_connections (provider_id, coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table public.provider_request_logs (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid references public.sourcing_providers(id) on delete set null,
  provider_key text not null,
  organization_id uuid references public.organizations(id) on delete cascade,
  job_id uuid,
  operation text not null,
  status_code int,
  ok boolean not null,
  latency_ms int,
  records_returned int,
  cost numeric(12,6) not null default 0,
  error text,
  created_at timestamptz not null default now()
);
create index provider_request_logs_org_idx on public.provider_request_logs (organization_id, created_at desc);
create index provider_request_logs_provider_idx on public.provider_request_logs (provider_key, created_at desc);

-- ---------------------------------------------------------------------
-- Searches, campaigns, jobs
-- ---------------------------------------------------------------------
create table public.saved_searches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  name text not null,
  description text,
  search_type text not null default 'company' check (search_type in ('company','contact')),
  filters jsonb not null,
  last_run_at timestamptz,
  run_count int not null default 0,
  -- recurring runs only when a user explicitly enables a schedule (creates a bulk job per run)
  schedule_cron text check (schedule_cron in ('daily','weekly','monthly')),
  schedule_enabled boolean not null default false,
  schedule_quantity int not null default 50 check (schedule_quantity between 1 and 5000),
  next_run_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index saved_searches_org_idx on public.saved_searches (organization_id, updated_at desc);

create table public.sourcing_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  owner_id uuid references auth.users(id) on delete set null,
  saved_search_id uuid references public.saved_searches(id) on delete set null,
  name text not null,
  description text,
  target_service text,       -- what the user sells, used for AI relevance
  status text not null default 'active' check (status in ('draft','active','paused','completed','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sourcing_campaigns_org_idx on public.sourcing_campaigns (organization_id, status);

create table public.sourcing_searches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  saved_search_id uuid references public.saved_searches(id) on delete set null,
  campaign_id uuid references public.sourcing_campaigns(id) on delete set null,
  search_type text not null default 'company',
  filters jsonb not null,
  providers_used text[] not null default '{}',
  result_count int not null default 0,
  credits_used int not null default 0,
  status text not null default 'completed' check (status in ('completed','partial','failed')),
  errors jsonb not null default '[]'::jsonb,
  -- short-lived server-side cache of the result page so "save selected" never trusts browser data
  results jsonb,
  next_cursors jsonb not null default '{}'::jsonb,
  results_expire_at timestamptz default now() + interval '24 hours',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sourcing_searches_org_idx on public.sourcing_searches (organization_id, created_at desc);

create table public.sourcing_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  campaign_id uuid references public.sourcing_campaigns(id) on delete set null,
  saved_search_id uuid references public.saved_searches(id) on delete set null,
  name text,
  search_type text not null default 'company',
  filters jsonb not null,
  options jsonb not null default '{}'::jsonb, -- {enrich:bool, verify_email:bool, find_contacts:bool, dedupe_strategy:'skip'|'update'}
  requested_quantity int not null check (requested_quantity between 1 and 50000),
  status text not null default 'pending_confirmation'
    check (status in ('pending_confirmation','queued','running','paused','completed','failed','cancelled')),
  estimate jsonb not null default '{}'::jsonb,
  estimated_credits int not null default 0,
  credits_used int not null default 0,
  provider_cost numeric(14,6) not null default 0,
  processed_count int not null default 0,
  created_count int not null default 0,
  updated_count int not null default 0,
  duplicate_count int not null default 0,
  failed_count int not null default 0,
  exhausted boolean not null default false, -- provider has no more matching records
  cursor jsonb not null default '{}'::jsonb,
  attempts int not null default 0,
  max_attempts int not null default 5,
  last_error text,
  locked_at timestamptz,
  locked_by text,
  idempotency_key text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index sourcing_jobs_idem on public.sourcing_jobs (organization_id, idempotency_key) where idempotency_key is not null;
create index sourcing_jobs_queue_idx on public.sourcing_jobs (status, created_at) where status in ('queued','running');
create index sourcing_jobs_org_idx on public.sourcing_jobs (organization_id, created_at desc);

-- ---------------------------------------------------------------------
-- Prospects
-- ---------------------------------------------------------------------
create table public.prospect_companies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  normalized_name text generated always as (public.ls_normalize_company_name(name)) stored,
  domain text,
  website text,
  industry_id uuid references public.industries(id) on delete set null,
  industry text,
  sub_industry text,
  description text,
  keywords text[] not null default '{}',
  business_model text,
  market_type text check (market_type in ('b2b','b2c','b2b2c','unknown')),
  employee_count int,
  employee_range text,
  founded_year int,
  country_iso2 char(2),
  state text,
  city text,
  district text,
  postal_code text,
  locality text,
  address text,
  phone_e164 text,
  phone_raw text,
  phone_status text not null default 'unverified'
    check (phone_status in ('verified','valid_format','unverified','invalid','unknown')),
  public_email citext,
  email_status text not null default 'unverified'
    check (email_status in ('verified','valid_format','unverified','invalid','unknown')),
  -- registration data is only stored with its source; never inferred.
  -- shape: {"gstin":{"value":"..","source":"provider|user","verified":false}, "cin":{..}, "udyam":{..}}
  registration jsonb not null default '{}'::jsonb,
  social_profiles jsonb not null default '{}'::jsonb,
  primary_source text,
  data_confidence numeric(5,2),
  discovery_date timestamptz not null default now(),
  last_verified_at timestamptz,
  assigned_to uuid references auth.users(id) on delete set null,
  campaign_id uuid references public.sourcing_campaigns(id) on delete set null,
  crm_record_id text,
  crm_transferred_at timestamptz,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint prospect_companies_domain_norm check (domain is null or domain = lower(domain))
);
create unique index prospect_companies_org_domain_uniq on public.prospect_companies (organization_id, domain) where domain is not null and archived_at is null;
create index prospect_companies_org_name_idx on public.prospect_companies (organization_id, normalized_name);
create index prospect_companies_org_phone_idx on public.prospect_companies (organization_id, phone_e164) where phone_e164 is not null;
create index prospect_companies_org_geo_idx on public.prospect_companies (organization_id, country_iso2, state, city);
create index prospect_companies_org_industry_idx on public.prospect_companies (organization_id, industry);
create index prospect_companies_name_trgm on public.prospect_companies using gin (name gin_trgm_ops);
create index prospect_companies_gstin_idx on public.prospect_companies (organization_id, ((registration->'gstin'->>'value'))) where registration ? 'gstin';

create table public.prospect_contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete cascade,
  full_name text not null,
  first_name text,
  last_name text,
  designation text,
  seniority text,
  department text,
  email citext,
  email_status text not null default 'unverified'
    check (email_status in ('verified','valid_format','unverified','invalid','unknown')),
  email_origin text check (email_origin in ('provider','user','inferred')), -- inferred = pattern guess; never shown as verified
  phone_e164 text,
  phone_raw text,
  phone_status text not null default 'unverified'
    check (phone_status in ('verified','valid_format','unverified','invalid','unknown')),
  profile_url text,
  country_iso2 char(2),
  city text,
  primary_source text,
  assigned_to uuid references auth.users(id) on delete set null,
  crm_record_id text,
  crm_transferred_at timestamptz,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index prospect_contacts_org_email_uniq on public.prospect_contacts (organization_id, email) where email is not null and archived_at is null;
create index prospect_contacts_company_idx on public.prospect_contacts (company_id);
create index prospect_contacts_org_phone_idx on public.prospect_contacts (organization_id, phone_e164) where phone_e164 is not null;
create index prospect_contacts_org_designation_idx on public.prospect_contacts (organization_id, designation);

create table public.prospect_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete cascade,
  contact_id uuid references public.prospect_contacts(id) on delete cascade,
  provider_key text not null,
  provider_record_id text not null,
  job_id uuid references public.sourcing_jobs(id) on delete set null,
  fetched_at timestamptz not null default now(),
  field_provenance jsonb not null default '{}'::jsonb, -- {"phone_e164":"google_places", ...}
  raw jsonb,                                          -- null when provider terms forbid retention
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (company_id is not null or contact_id is not null)
);
create unique index prospect_sources_uniq on public.prospect_sources (organization_id, provider_key, provider_record_id);

create table public.prospect_enrichment (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete cascade,
  contact_id uuid references public.prospect_contacts(id) on delete cascade,
  target_service text,
  model text not null,
  prompt_version text not null,
  input_hash text not null,
  facts jsonb not null default '{}'::jsonb,        -- restated from source data, each with provenance
  ai_insights jsonb not null default '{}'::jsonb,  -- labelled AI-generated hypotheses
  status text not null default 'completed' check (status in ('completed','failed')),
  error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index prospect_enrichment_company_idx on public.prospect_enrichment (company_id, created_at desc);

create table public.prospect_verifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete cascade,
  contact_id uuid references public.prospect_contacts(id) on delete cascade,
  channel text not null check (channel in ('email','phone')),
  value text not null,
  status text not null check (status in ('verified','valid_format','unverified','invalid','unknown')),
  checks jsonb not null default '{}'::jsonb, -- {"syntax":true,"mx":true,"disposable":false,"catch_all":null,"provider":{"key":"hunter","result":"deliverable"}}
  provider_key text,
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index prospect_verifications_lookup on public.prospect_verifications (organization_id, channel, value, checked_at desc);

create table public.scoring_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  is_default boolean not null default false,
  weights jsonb not null default '{"industry":25,"geography":15,"company_profile":20,"decision_maker":20,"contact_completeness":10,"verification":10}'::jsonb,
  -- ICP definition: {"industries":[], "countries":[], "states":[], "cities":[], "employee_ranges":[], "designations":[], "keywords":[]}
  icp jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index scoring_profiles_default_uniq on public.scoring_profiles (organization_id) where is_default;

create table public.prospect_scores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_id uuid not null references public.prospect_companies(id) on delete cascade,
  contact_id uuid references public.prospect_contacts(id) on delete cascade,
  scoring_profile_id uuid references public.scoring_profiles(id) on delete set null,
  total int not null check (total between 0 and 100),
  category text not null check (category in ('high_fit','good_fit','moderate_fit','low_fit')),
  icp_fit int not null check (icp_fit between 0 and 100),
  contact_completeness int not null check (contact_completeness between 0 and 100),
  data_confidence int not null check (data_confidence between 0 and 100),
  buying_intent int check (buying_intent between 0 and 100), -- null unless evidence exists
  intent_evidence jsonb,
  breakdown jsonb not null,  -- per-criterion points + reasons
  weights jsonb not null,
  computed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index prospect_scores_current_uniq on public.prospect_scores (company_id, coalesce(contact_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index prospect_scores_org_total_idx on public.prospect_scores (organization_id, total desc);

create table public.prospect_tags (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  color text not null default 'slate',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, name)
);

create table public.prospect_tag_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  tag_id uuid not null references public.prospect_tags(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete cascade,
  contact_id uuid references public.prospect_contacts(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (company_id is not null or contact_id is not null)
);
create unique index prospect_tag_links_uniq on public.prospect_tag_links (tag_id, coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(contact_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table public.prospect_change_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  entity_type text not null check (entity_type in ('company','contact')),
  entity_id uuid not null,
  change_type text not null check (change_type in ('create','update','merge','archive','delete','crm_transfer','import')),
  changed_by uuid references auth.users(id) on delete set null,
  source text,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index prospect_change_history_entity_idx on public.prospect_change_history (entity_type, entity_id, created_at desc);

create table public.sourcing_job_results (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.sourcing_jobs(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete set null,
  contact_id uuid references public.prospect_contacts(id) on delete set null,
  provider_key text not null,
  provider_record_id text,
  outcome text not null check (outcome in ('created','updated','duplicate_skipped','failed')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sourcing_job_results_job_idx on public.sourcing_job_results (job_id, outcome);

-- ---------------------------------------------------------------------
-- Credits & plans
-- ---------------------------------------------------------------------
create table public.sourcing_credit_costs (
  action text primary key check (action in ('company_discovery','contact_discovery','contact_reveal','email_verification','phone_verification','ai_enrichment','ai_research','ai_outreach')),
  credits int not null check (credits >= 0),
  charge_on_failure boolean not null default false,
  description text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table public.sourcing_plans (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  monthly_credits int not null,
  max_users int,
  max_bulk_job_size int not null default 100,
  features jsonb not null default '{}'::jsonb, -- {"bulk":true,"ai_scoring":true,"crm":true,"multi_provider":true,"analytics":"advanced"}
  is_public boolean not null default true,
  sort_order int not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.sourcing_credits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  plan_id uuid references public.sourcing_plans(id) on delete set null,
  custom_limits jsonb not null default '{}'::jsonb,
  monthly_allocation int not null default 0,
  balance int not null default 0 check (balance >= 0),
  purchased_balance int not null default 0 check (purchased_balance >= 0),
  period_start timestamptz not null default date_trunc('month', now()),
  period_end timestamptz not null default (date_trunc('month', now()) + interval '1 month'),
  low_balance_threshold int not null default 50,
  low_balance_alerted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.sourcing_credit_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('debit','refund','allocation','purchase','adjustment','expiry')),
  action text,
  quantity int not null default 1,
  amount int not null, -- negative = debit
  balance_after int not null,
  idempotency_key text,
  reference_type text,
  reference_id uuid,
  note text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index sourcing_credit_tx_idem on public.sourcing_credit_transactions (organization_id, idempotency_key) where idempotency_key is not null;
create index sourcing_credit_tx_org_idx on public.sourcing_credit_transactions (organization_id, created_at desc);

-- ---------------------------------------------------------------------
-- Outreach compliance
-- ---------------------------------------------------------------------
create table public.outreach_drafts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete cascade,
  contact_id uuid references public.prospect_contacts(id) on delete cascade,
  campaign_id uuid references public.sourcing_campaigns(id) on delete set null,
  channel text not null check (channel in ('email','linkedin','whatsapp','sms','call_script')),
  purpose text not null default 'introduction' check (purpose in ('introduction','proposal','follow_up','pitch')),
  tone text,
  language text not null default 'en',
  length text not null default 'short' check (length in ('short','detailed')),
  subject text,
  body text not null,
  status text not null default 'draft' check (status in ('draft','approved','rejected','sent')),
  eligibility jsonb not null default '{}'::jsonb, -- result of compliance check at generation time
  model text,
  created_by uuid references auth.users(id) on delete set null,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index outreach_drafts_org_idx on public.outreach_drafts (organization_id, created_at desc);

create table public.suppression_list (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null check (channel in ('email','phone','whatsapp','all')),
  value text not null,       -- lower-cased email, E.164 phone, or domain prefixed '@'
  reason text not null default 'opt_out' check (reason in ('opt_out','unsubscribe','bounce','complaint','legal_request','manual','dnc_registry')),
  source text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, channel, value)
);

create table public.consent_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid references public.prospect_contacts(id) on delete cascade,
  company_id uuid references public.prospect_companies(id) on delete cascade,
  channel text not null check (channel in ('email','phone','whatsapp','sms')),
  lawful_basis text not null check (lawful_basis in ('consent','legitimate_interest','contract','legal_obligation','not_established')),
  status text not null default 'granted' check (status in ('granted','withdrawn','not_obtained')),
  jurisdiction text, -- 'IN-DPDP', 'EU-GDPR', 'AE-PDPL', 'US-CANSPAM', ...
  evidence text,
  recorded_by uuid references auth.users(id) on delete set null,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index consent_records_contact_idx on public.consent_records (contact_id, channel, captured_at desc);

create table public.outreach_frequency_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null,
  max_messages int not null default 3,
  window_days int not null default 30,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, channel)
);

create table public.sourcing_audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  entity_type text,
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sourcing_audit_logs_org_idx on public.sourcing_audit_logs (organization_id, created_at desc);

-- ---------------------------------------------------------------------
-- Prospect view (one row per contact, plus companies without contacts)
-- security_invoker => RLS of the underlying tables applies.
-- ---------------------------------------------------------------------
create view public.prospects with (security_invoker = true) as
select
  coalesce(ct.id, c.id) as id,
  c.organization_id,
  c.id as company_id,
  ct.id as contact_id,
  c.name as company_name,
  ct.full_name as contact_name,
  ct.designation,
  c.industry,
  c.sub_industry,
  c.country_iso2,
  c.state,
  c.city,
  c.website,
  c.domain,
  coalesce(ct.email::text, c.public_email::text) as email,
  case when ct.email is not null then ct.email_status else c.email_status end as email_status,
  coalesce(ct.phone_e164, c.phone_e164) as phone,
  case when ct.phone_e164 is not null then ct.phone_status else c.phone_status end as phone_status,
  s.total as score,
  s.category as score_category,
  coalesce(ct.primary_source, c.primary_source) as source_provider,
  c.discovery_date,
  coalesce(ct.assigned_to, c.assigned_to) as assigned_to,
  coalesce(ct.crm_transferred_at, c.crm_transferred_at) as crm_transferred_at,
  c.campaign_id,
  c.employee_range
from public.prospect_companies c
left join public.prospect_contacts ct on ct.company_id = c.id and ct.archived_at is null
left join lateral (
  select ps.total, ps.category from public.prospect_scores ps
  where ps.company_id = c.id and (ps.contact_id is not distinct from ct.id)
  limit 1
) s on true
where c.archived_at is null;

-- ---------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'geographic_countries','geographic_states','geographic_cities','geographic_localities','industries',
    'sourcing_providers','provider_connections','saved_searches','sourcing_campaigns','sourcing_searches',
    'sourcing_jobs','prospect_companies','prospect_contacts','prospect_sources','prospect_enrichment',
    'prospect_verifications','scoring_profiles','prospect_scores','prospect_tags','prospect_tag_links',
    'sourcing_job_results','sourcing_credit_costs','sourcing_plans','sourcing_credits','outreach_drafts',
    'suppression_list','consent_records','outreach_frequency_rules'
  ] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.ls_touch_updated_at()', t || '_touch', t);
  end loop;
end $$;
