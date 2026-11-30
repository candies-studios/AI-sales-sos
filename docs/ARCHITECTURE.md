# Architecture assessment & implementation plan

## 1. Assessment (Phase 1)

This module was built without access to the private AI SalesOS repository. To keep it a drop-in that cannot break existing auth, CRM, WhatsApp automation or billing, it makes these assumptions:

| Existing concern | How the module handles it |
|---|---|
| Tenancy | Expects `organizations` + `organization_members(organization_id, user_id, role)`. Creates them **only if missing**. All RLS goes through 3 helper functions you can repoint. |
| Auth | Uses Supabase Auth JWTs. No changes to auth tables. |
| CRM | Untouched. Transfer goes through `_shared/crm-mapping.ts` (env-configured table names) using the **user's** client, so your CRM RLS still applies. Duplicates are checked by email/phone before insert. |
| Billing / subscriptions | Separate sourcing ledger (`sourcing_credits`, `sourcing_credit_transactions`, `sourcing_plans`). Hook your existing billing webhooks to `ls_adjust_credits(org,'purchase',…)` and `ls-admin set_plan`. |
| WhatsApp automation | Not called. Outreach produces drafts with channel eligibility (opt-in, template requirements) that your WhatsApp module should honour. |
| Design system | shadcn-compatible primitives in `src/components/ui`. Replace them with your own. |

**Integration checklist for the real repo:** map tenant helpers → map CRM columns → connect billing events → replace UI primitives → add the `/lead-sourcing/*` route and sidebar entry.

## 2. System overview

```
Browser (React module) ──JWT──▶ Edge Functions (Deno) ──service role──▶ Postgres (RLS)
   │  reads via RLS                  │  providers via registry                ▲
   └──────────── Supabase Realtime ◀─┘  Claude API (structured tool output)   │
                                        pg_cron ─▶ ls-job-worker ─────────────┘
```

* **Reads** go straight from the browser to Postgres under RLS (prospects, jobs, ledger, analytics RPC).
* **Writes with side effects** (provider calls, credits, AI, CRM, verification, imports) only go through Edge Functions. These authenticate the JWT, check membership and role in code, then use the service role.
* **Secrets** (provider keys, Anthropic key) exist only as Edge Function secrets. `sourcing_providers.secret_env_name` stores the *name* of the secret, never its value.

## 3. Data model (key tables)

| Table | Purpose |
|---|---|
| `geographic_countries / states / cities / localities` | Global geography; India has all 28 states + 8 UTs, priority metros, PIN-coded business hubs. Full import via script. |
| `industries` | Global tree (33 top-level, ~150 sub) + org-custom categories. |
| `sourcing_providers`, `provider_connections`, `provider_request_logs` | Provider registry, health, per-request cost/latency/status logs (powers rate limiting & cost analytics). |
| `saved_searches`, `sourcing_searches` | Saved filters (opt-in schedules) and run history with a 24h server-side result cache. "Save selected" never trusts browser data. |
| `sourcing_jobs`, `sourcing_job_results` | Bulk queue with cursor, lease locking (`FOR UPDATE SKIP LOCKED`), retries, per-record outcomes. |
| `prospect_companies`, `prospect_contacts` | Prospects. Verification status per channel, registration JSON with provenance, CRM link. |
| `prospect_sources` | Provider record IDs + field provenance (+ raw payload only when the provider permits storage). |
| `prospect_enrichment` | `facts` (copied with provenance) vs `ai_insights` (hypotheses), prompt version, input hash. |
| `prospect_verifications` | Every email/phone check with the individual checks performed. |
| `scoring_profiles`, `prospect_scores` | Configurable weights + ICP; separate ICP fit, completeness, data confidence, intent (null unless evidenced) with reasons. |
| `prospect_change_history` | Before/after for every create/update/merge/import/CRM transfer. |
| `sourcing_credits`, `sourcing_credit_transactions`, `sourcing_credit_costs`, `sourcing_plans` | Plans, balances, append-only ledger with idempotency keys. |
| `outreach_drafts`, `suppression_list`, `consent_records`, `outreach_frequency_rules` | Compliance-aware outreach preparation. |
| `sourcing_audit_logs` | Audit trail for searches, jobs, AI, CRM and every admin action. |
| `prospects` (view) | One row per contact (or company without contacts) with best score; `security_invoker` so RLS applies. |

All org tables include a UUID PK, `organization_id` FK, `created_at` and `updated_at` (trigger), indexes and constraints. Duplicate safety at the DB level: unique `(org, domain)`, `(org, email)` and `(org, provider, provider_record_id)`.

## 4. Provider abstraction

`SourcingProvider` (in `_shared/providers/types.ts`) declares optional capabilities: `searchCompanies`, `searchContacts`, `revealContact`, `verifyEmail`, and `testConnection`. Each provider ships with:

* credentials via a named secret → `MissingCredentialsError` ⇒ "waiting for credentials" in the UI,
* rate limiting (per-minute, DB-backed) and monthly quotas,
* retry with exponential backoff, timeouts, and 429 handling (jobs back off for a lease period),
* cost tracking per successful request,
* field mapping into `NormalizedCompany` / `NormalizedContact`,
* pagination via an opaque cursor,
* activation, priority, supported countries and content-storage policy set by the super admin.

To add a provider, write an adapter, register it in `registry.ts`, and insert a `sourcing_providers` row.

| Adapter | Endpoints used | Notes |
|---|---|---|
| Apollo | `POST /mixed_companies/search`, `POST /mixed_people/api_search`, `POST /people/match` | People search needs a master key and returns no emails/phones. Reveal is a separate, credit-charged action. |
| Hunter | `GET /domain-search`, `GET /email-verifier`, `GET /account` | Hunter's own "valid" is re-verified before we mark anything verified. |
| Google Places (New) | `POST /places:searchText` with field mask | Live display only by default (Maps Platform caching terms). Excluded from bulk jobs unless storage is explicitly allowed. |
| Built-in email checks | DNS-over-HTTPS MX/A, disposable/free/role detection | Max status `valid_format`. |

## 5. Key flows

**Interactive search:** validate filters server-side → pick usable providers (plan: single vs multi-provider) → fetch a page → apply availability filters → charge credits per returned record (idempotent per provider page) → flag records already in the DB → cache results → return. If caching fails, credits are refunded.

**Bulk sourcing (§14):** estimate (provider total, credits, provider cost, balance) → job created as `pending_confirmation` → user confirms → `queued` → the worker (pg_cron, every minute) claims the job with a lease and processes one page: charge → upsert/dedupe → refund duplicates and failures → optional contact discovery, verification and enrichment → score → record per-record outcome → advance the cursor. Supports pause, resume, cancel and retry, and pauses itself on insufficient credits or missing credentials. It completes when the target is reached or **the source is exhausted (never padded)**.

**Dedupe (§13):** exact = provider ID, GSTIN, CIN or domain; strong = phone, email, or name + city; possible = name only (never auto-merged). Strategies: skip, update (fill empty fields only), merge (union keywords, social profiles and registrations), keep separate. Every change is written to history. Existing values are never overwritten silently.

**Scoring (§11):** deterministic and explainable. Default weights are 25/15/20/20/10/10, configurable per org and rescaled to 100. Categories: High (80+), Good (60+), Moderate (40+), Low. Intent stays `null` unless evidence-backed signals are integrated.

**AI enrichment (§10):** Claude is called with forced tool output against a JSON schema. The system prompt forbids inventing facts and treats provider text as untrusted (prompt-injection safe). The AI can fill industry or market type only when they are empty and confidence is not low, and the change is logged as "AI-classified".

## 6. Security

RLS on every table; ledger, audit and job-result tables are server-write-only; `provider_connections` is admin-only; credit functions are `SECURITY DEFINER` with `EXECUTE` revoked from users; CORS allow-list; input validation on every function; idempotency keys on every charged call; the worker uses a shared secret; search results are cached server-side so saved data can't be forged by the client; raw provider payloads are purged after 180 days, cached search results after 24h.

## 7. Phased plan & status

| Phase | Scope | Status in this repo |
|---|---|---|
| 1 | Inspect app, spec, reusable components, DB relationships | Done as an assumption-based assessment (above); confirm against the real repo |
| 2 | Migrations, RLS, provider abstraction, provider config | ✅ Built + tested (PGlite run, RLS suite) |
| 3 | Dashboard, advanced search, India + global geography, company discovery | ✅ Built; live discovery waits for provider keys |
| 4 | Decision-makers, enrichment, verification, AI scoring | ✅ Built; Apollo/Hunter/Claude wait for keys |
| 5 | Bulk sourcing, dedupe, prospect DB, CSV/Excel import/export | ✅ Built |
| 6 | CRM integration, campaigns, AI outreach | ✅ Built; CRM needs column mapping |
| 7 | Credits & billing, super admin, analytics | ✅ Built; connect your payment webhooks |
| 8 | Security/integration testing, performance, docs, deploy | Unit + DB tests done; provider integration tests pending keys (see TESTING.md) |

## 8. Known limits / next steps

* Phone verification has no authorised provider configured, so phones top out at `valid_format`. Add an adapter with the `phone_verify` capability (e.g. a licensed HLR/number-lookup service) to reach `verified`.
* GSTIN/CIN/Udyam are format-checked only. Add an authorised GST/MCA data provider to mark them verified.
* Buying-intent scoring is intentionally disabled until a legitimate intent-data source is connected.
* For very large orgs (>1M prospects), move the analytics RPC to a materialised view refreshed by cron.
