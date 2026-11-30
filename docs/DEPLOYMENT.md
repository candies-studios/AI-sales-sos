# Deployment

## 1. Database

```bash
supabase link --project-ref rnkfmmqdmxgdulskquno
supabase db push        # 4 migrations: core, RLS+functions, seed, cron
```

Enable **pg_cron** and **pg_net** (Dashboard → Database → Extensions) *before* pushing, otherwise the cron migration skips itself. You can re-run it later.

Create the Vault secrets that the cron job uses:

```sql
select vault.create_secret('https://<ref>.supabase.co', 'ls_project_url');
select vault.create_secret('<long random string>', 'ls_worker_secret');
```

## 2. Edge Function secrets

Copy the server section of `.env.example` to `supabase/.env` and fill it in:

```bash
supabase secrets set --env-file supabase/.env
supabase functions deploy
```

| Secret | Required for |
|---|---|
| `ANTHROPIC_API_KEY`, `CLAUDE_MODEL` | Enrichment, outreach drafts |
| `APOLLO_API_KEY` (master key) | Company search, people search, contact reveal |
| `HUNTER_API_KEY` | Domain contact search, email verification |
| `GOOGLE_PLACES_API_KEY` | Local business discovery (live display) |
| `LS_WORKER_SECRET` | Bulk job worker (must equal the Vault `ls_worker_secret`) |
| `LS_ALLOWED_ORIGINS` | CORS allow-list |
| `CRM_LEADS_TABLE`, `CRM_TASKS_TABLE`, `CRM_ACTIVITIES_TABLE` | CRM transfer |

Merge `supabase/config.toml` into your existing config. `ls-job-worker` has `verify_jwt = false` because it authenticates with the worker secret instead.

## 3. First-time setup

```sql
-- your platform admin(s)
insert into public.platform_admins (user_id) values ('<auth user uuid>');
```

Then in the app, go to **Super Admin**:

1. **Providers:** activate the providers you have contracts for and click *Test*. Set cost per request and rate limits from your provider plan.
2. **Organisations:** assign a plan (this creates the credit account and the first allocation).
3. **Credit costs & plans:** adjust them to your pricing.

To load full geography (all states and cities worldwide, plus every Indian PIN code):

```bash
SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npm run geo:import -- --world ./countries+states+cities.json --countries IN,AE,US,GB,CA,AU,SG,SA,DE,FR
SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npm run geo:import -- --pincodes ./all_india_pincode.csv
```

## 4. Frontend (Vercel)

* Framework preset: Vite. Build command `npm run build`, output `dist`.
* Env vars: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` only. Never add provider keys here.
* SPA rewrite: add `vercel.json` with `{ "rewrites": [{ "source": "/(.*)", "destination": "/" }] }` if the host app doesn't already have one.

## 5. Billing hook-up

When your existing payment flow confirms a purchase or a plan change, call (with the service role):

```sql
select public.ls_adjust_credits('<org>', 'purchase', 5000, 'Top-up order #123', null, 'order-123');
```

The idempotency key (`order-123`) makes webhook retries safe. For plan changes, call `ls-admin` → `set_plan`, or update `sourcing_credits.plan_id` and `monthly_allocation` directly.

## 6. Operations

* **Stuck jobs:** the job lease expires after 5 minutes and another worker picks the job up automatically. After 5 failed attempts a job becomes `failed`; the user or an admin can retry it.
* **Provider outage:** jobs back off and retry. Interactive search shows a per-provider error but still returns results from the other providers.
* **Data retention:** raw provider payloads are purged after 180 days, search caches after 24 hours. Deleting a company cascades to its contacts, scores, enrichment and verifications. For erasure requests, delete the contact and add the email or phone to `suppression_list` with reason `legal_request`.
* **Monitoring:** Super Admin → Overview shows provider requests, error rate, latency and cost. The audit log covers every admin and data action.

## 7. Hosting the frontend on GitHub Pages

GitHub Pages can't run the Vite source directly. The page must be **built** first, otherwise you get a blank page.

1. Repo → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. The Supabase URL and publishable key are already in `.env.production` (public values; RLS protects the data).
3. Push to `main` (or run **Actions → Deploy to GitHub Pages → Run workflow**).

The workflow (`.github/workflows/deploy-pages.yml`) builds with the correct `/<repo-name>/` base path and adds a `404.html` fallback so deep links work.
Pages only hosts the frontend. The database and Edge Functions still have to be deployed to Supabase (sections 1–3).
