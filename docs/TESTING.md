# Testing report

Test date: 30 Nov 2026. Environment: Node 22, Deno 2.x, PGlite (Postgres 17 in WASM) with stubbed Supabase `auth` schema and roles.

## Executed and passing

| Suite | What it covers | Result |
|---|---|---|
| `npm test` (Vitest, 22 tests) | Indian mobile/landline/toll-free normalisation (`+91`, `0`, `091`, `0091`, spaces); UAE/US/UK/SG/SA formats; format ≠ verified; domain and company-name normalisation (matches SQL); employee bands; email syntax, disposable, free-mail and role detection; status derivation (catch-all never "verified"); scoring breakdown sums to total, categories, weight rescaling, intent stays null; dedupe exact/strong/possible; non-destructive merge; GSTIN checksum, CIN, Udyam; multi-country filter validation, PIN validation | ✅ 22/22 |
| `tsc --noEmit` (strict) + `vite build` | Whole React module | ✅ |
| `deno check` + `deno lint` | All 13 Edge Functions + shared code (strict) | ✅ |
| Migrations applied to a clean DB | 4 migrations, 34 countries, 43 states (36 India + 7 UAE), 43 seed cities, 26 PIN-coded hubs, 188 industries | ✅ |
| `supabase/tests/rls_isolation_test.sql` | Org A can't read or write Org B (tables + `prospects` view); users can't modify balances, insert ledger rows or call credit functions; `provider_connections` hidden; members can't delete or edit suppression entries; idempotent charge (no double charge), overdraft blocked, refund and no double refund; per-org domain uniqueness; SQL name normaliser | ✅ all assertions |

## Mapping to the required test list (§29)

| # | Test | Status |
|---|---|---|
| 1–4 | India / UAE / USA / multi-country search | Filter validation and provider query building ✅ (unit). **Live provider calls pending API keys.** |
| 5–6 | City / industry filtering | ✅ unit (validation, location strings, ICP matching) · live pending keys |
| 7 | Decision-maker discovery | Code complete · **pending Apollo master key / Hunter key** |
| 8 | Contact enrichment | Code complete · **pending `ANTHROPIC_API_KEY`** |
| 9 | Email verification | Local checks ✅ unit · Hunter verifier pending key |
| 10 | Phone validation | ✅ unit (format/country/line type) |
| 11 | Duplicate detection | ✅ unit + DB uniqueness |
| 12 | Bulk sourcing | Queue claim/lease SQL ✅ applied · end-to-end pending provider keys + cron |
| 13 | Credit deduction | ✅ DB tests (atomic, idempotent, refund, no overdraft) |
| 14 | Failed API requests | Retry, backoff, 429 and refund paths implemented · verify with live keys |
| 15 | CRM transfer | Pending your `CRM_LEADS_TABLE` mapping |
| 16 | CSV import/export | Parser and mapping built · run with a sample file after deploy |
| 17–18 | RLS / cross-tenant isolation | ✅ DB tests |
| 19 | Role permissions | ✅ member vs owner delete/suppression; admin-only functions return 403 in code |
| 20 | Subscription limits | Enforced in `ls-search`, `ls-job` and the worker · verify per plan after deploy |

**Rule (§29):** no provider-dependent feature counts as complete until it has run against real provider responses. After adding keys, run the checklist below in staging and record the results here.

## Staging checklist after keys are added

1. Super Admin → Providers → *Test* each provider. All should show "Connection OK".
2. Company Search: *Real Estate · Navi Mumbai, Maharashtra* → results appear, credits are deducted once per page, and running the same search again doesn't double-charge.
3. Save 5 results with "Skip duplicate", then save them again → second run shows 5 duplicates and 0 created.
4. Company profile → Find more contacts → Reveal one contact → Verify → status becomes `verified` or `valid_format`/`invalid` (never `verified` on a catch-all domain).
5. Enrich → the AI panel shows the hypothesis label; provider fields are unchanged.
6. Bulk source 50 with contacts → watch Jobs update in real time; pause and resume; cancel.
7. Set the balance to 5 credits → the job pauses with an "insufficient credits" message.
8. Import a 1,000-row CSV with bad GSTINs and phones → row warnings appear and no invalid IDs are stored.
9. Add to CRM twice → the second time reports "already in CRM".
10. Generate a WhatsApp draft for a contact without opt-in → "Not eligible to send".
11. Sign in as a user from another org → none of the above data is visible.
