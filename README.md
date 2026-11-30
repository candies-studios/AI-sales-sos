# AI SalesOS · Lead Sourcing & Prospecting Engine

A multi-tenant lead sourcing module for **AI SalesOS** (React + Supabase). It finds companies and decision-makers through authorised data providers, enriches and scores them with Claude, verifies contact data, removes duplicates and hands qualified prospects to your existing CRM. India is a primary market, and the module also works internationally.

> **Status:** Production-ready code structure. All features that depend on an external provider (Apollo, Hunter, Google Places, Claude) are built and type-checked, but they stay **waiting for credentials** until you add the API keys. The app shows this on the *Integrations* page. Nothing in the app is mocked or hard-coded.

## What's inside

| Area | Where |
|---|---|
| Database: 30+ tables, RLS, credit ledger, job queue, analytics | `supabase/migrations/` |
| Reference data: 34 countries, every Indian state & UT, priority cities, PIN-coded business hubs, 33 industries with ~150 sub-industries, plans, credit costs, providers | `supabase/migrations/…_seed.sql` |
| Provider abstraction + Apollo / Hunter / Google Places adapters | `supabase/functions/_shared/providers/` |
| Edge Functions (13): search, save, bulk jobs + worker, contacts, enrichment, verification, scoring, CRM transfer, outreach, import, admin | `supabase/functions/ls-*` |
| Pure, unit-tested logic: phone (+91 etc.), email, scoring, dedupe, GSTIN/CIN/Udyam, filters | `supabase/functions/_shared/lib/` |
| React module (13 screens) | `src/modules/lead-sourcing/` |
| Tenant-isolation & ledger SQL tests | `supabase/tests/rls_isolation_test.sql` |
| Full world + India PIN-code geography importer | `scripts/import-geography.ts` |
| Docs | `docs/` |

## Quick start (standalone)

```bash
npm install
cp .env.example .env            # fill VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
supabase link --project-ref rnkfmmqdmxgdulskquno
supabase db push                # applies the 4 migrations
supabase secrets set --env-file supabase/.env   # ANTHROPIC_API_KEY, APOLLO_API_KEY, … (see .env.example)
supabase functions deploy       # deploys all ls-* functions
npm run dev                     # http://localhost:5173/lead-sourcing
```

Then follow **docs/DEPLOYMENT.md**. It covers the one-time setup: cron worker, Vault secrets, your first platform admin, and assigning a plan to an organisation.

## Embedding in the existing AI SalesOS app

1. Copy `supabase/migrations`, `supabase/functions/ls-*`, `supabase/functions/_shared`, and `src/modules/lead-sourcing` into the repo.
2. If your tenant tables are not named `organizations` / `organization_members(role)`, edit **only** the three helper functions at the top of `…_core.sql` (`ls_is_member`, `ls_has_role`, `ls_is_platform_admin`). Every RLS policy goes through them.
3. Mount the module:
   ```tsx
   import { LeadSourcingModule } from "@/modules/lead-sourcing";
   <Route path="/lead-sourcing/*" element={<LeadSourcingModule orgId={currentOrg.id} />} />
   ```
4. Swap `src/components/ui/index.tsx` and `src/lib/supabase.ts` for your existing shadcn components and Supabase client. The component names and props match.
5. CRM: set `CRM_LEADS_TABLE` (plus optional tasks/activities tables) and adapt `supabase/functions/_shared/crm-mapping.ts` to your column names. The module **never** creates CRM tables of its own.

## Scripts

| Command | What it does |
|---|---|
| `npm test` | 22 unit tests (normalisation, scoring, dedupe, verification, registration IDs, filters) |
| `npm run typecheck` / `npm run build` | Strict TypeScript + Vite production build |
| `npm run check:functions` | `deno check` of every Edge Function |
| `npm run db:test` | RLS / cross-tenant / credit-ledger tests against `$SUPABASE_DB_URL` (local/staging only) |
| `npm run geo:import -- --world <json> --pincodes <csv>` | Load every state/city worldwide and all Indian PIN codes |

## Guardrails built in

- No scraping, no CAPTCHA/login bypass. Data comes only from authorised APIs or user uploads.
- Data is never fabricated. A bulk job stops when the provider runs out of records. AI output is stored apart from sourced facts and is always labelled as a hypothesis.
- `valid_format` is never shown as `verified`. Only a provider-confirmed check on a domain that is not catch-all counts as verified.
- Credits are charged atomically and idempotently. Failed operations and duplicates are refunded automatically.
- Outreach is draft-only. The module checks suppression lists, consent records, frequency limits and country rules (DPDP, GDPR, CASL, the Spam Act, WhatsApp opt-in) before anything can be marked eligible.
- Google Places content is shown live only (`allow_content_storage = false`) until your legal review and agreement say otherwise.

See `docs/ARCHITECTURE.md` for the architecture assessment and phased plan, and `docs/TESTING.md` for the testing report.
