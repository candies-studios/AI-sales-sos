// POST /ls-job-worker — invoked every minute by pg_cron (see migration ..._cron.sql).
// Processes one batch per claimed job, then releases the lease so the next tick continues.
// Auth: x-worker-secret header must equal LS_WORKER_SECRET.
import { admin, getPlan } from "../_shared/context.ts";
import { consumeCredits, refundCredits } from "../_shared/credits.ts";
import { enrichCompany } from "../_shared/enrichment.ts";
import { handler, HttpError, json } from "../_shared/http.ts";
import type { DedupeStrategy } from "../_shared/lib/dedupe.ts";
import type { NormalizedCompany, SearchFilters } from "../_shared/lib/types.ts";
import { passesAvailability, scoreCompany, upsertCompany, upsertContact } from "../_shared/pipeline.ts";
import { RateLimitedError } from "../_shared/providers/http.ts";
import { providerByKey, providersFor } from "../_shared/providers/registry.ts";
import { MissingCredentialsError } from "../_shared/providers/types.ts";
import { recordVerification, verifyEmail } from "../_shared/verification.ts";

const SECRET = Deno.env.get("LS_WORKER_SECRET");
const TIME_BUDGET_MS = 45_000;

interface Cursor { providers: string[]; index: number; pages: Record<string, unknown> }
// deno-lint-ignore no-explicit-any
type Job = Record<string, any>;

Deno.serve(handler(async (req, body) => {
  if (!SECRET || req.headers.get("x-worker-secret") !== SECRET) throw new HttpError(401, "unauthorized", "Invalid worker secret");
  const maxJobs = Math.min(Number(body.max_jobs) || 3, 10);
  const started = Date.now();
  const worker = `w-${crypto.randomUUID().slice(0, 8)}`;
  const processed: unknown[] = [];
  const scheduled = await enqueueScheduledSearches();

  for (let i = 0; i < maxJobs && Date.now() - started < TIME_BUDGET_MS - 10_000; i++) {
    const { data: job, error } = await admin.rpc("ls_claim_sourcing_job", { p_worker: worker, p_lease_seconds: 300 });
    if (error) throw new HttpError(500, "claim_failed", error.message);
    if (!job?.id) break;
    processed.push(await runBatch(job as Job, started));
  }
  return json(req, { worker, scheduled, processed });
}));

/**
 * Saved searches with an explicit, user-enabled schedule become queued bulk jobs when due.
 * Nothing runs unless schedule_enabled = true was set by a user.
 */
async function enqueueScheduledSearches(): Promise<number> {
  const now = new Date();
  const { data: due } = await admin.from("saved_searches")
    .select("id, organization_id, created_by, name, filters, schedule_cron, schedule_quantity, next_run_at")
    .eq("schedule_enabled", true).lte("next_run_at", now.toISOString()).limit(20);
  let n = 0;
  for (const s of due ?? []) {
    const next = new Date(s.next_run_at);
    while (next <= now) {
      if (s.schedule_cron === "daily") next.setUTCDate(next.getUTCDate() + 1);
      else if (s.schedule_cron === "weekly") next.setUTCDate(next.getUTCDate() + 7);
      else next.setUTCMonth(next.getUTCMonth() + 1);
    }
    await admin.from("saved_searches").update({ next_run_at: next.toISOString(), last_run_at: now.toISOString() }).eq("id", s.id);
    const plan = await getPlan(s.organization_id);
    if (!plan.features.bulk) continue;
    const { usable } = await providersFor("company_search", s.organization_id);
    const keys = usable.filter((p) => p.row.config.allow_content_storage !== false).map((p) => p.row.key);
    if (!keys.length) continue;
    const { error } = await admin.from("sourcing_jobs").insert({
      organization_id: s.organization_id, created_by: s.created_by, saved_search_id: s.id, name: `Scheduled: ${s.name}`,
      filters: s.filters, options: { dedupe_strategy: "skip" }, requested_quantity: Math.min(s.schedule_quantity, plan.max_bulk_job_size || s.schedule_quantity),
      status: "queued", idempotency_key: `sched:${s.id}:${s.next_run_at}`, cursor: { providers: keys, index: 0, pages: {} },
    });
    if (!error) n++;
  }
  return n;
}

async function runBatch(job: Job, started: number) {
  const cursor: Cursor = job.cursor?.providers ? job.cursor : { providers: [], index: 0, pages: {} };
  const filters = job.filters as SearchFilters;
  const options = job.options ?? {};
  const strategy = (options.dedupe_strategy ?? "skip") as DedupeStrategy;
  const counters = { processed: 0, created: 0, updated: 0, duplicate: 0, failed: 0, credits: 0 };
  const finish = async (status: string, extra: Record<string, unknown> = {}) => {
    const { data: fresh } = await admin.from("sourcing_jobs").select("status").eq("id", job.id).single();
    // Respect pause/cancel requested by the user while this batch was running
    const finalStatus = fresh && ["paused", "cancelled"].includes(fresh.status) ? fresh.status : status;
    await admin.from("sourcing_jobs").update({
      status: finalStatus, cursor, locked_at: status === "running" && extra.backoff ? new Date().toISOString() : null, locked_by: null,
      processed_count: job.processed_count + counters.processed, created_count: job.created_count + counters.created,
      updated_count: job.updated_count + counters.updated, duplicate_count: job.duplicate_count + counters.duplicate,
      failed_count: job.failed_count + counters.failed, credits_used: job.credits_used + counters.credits,
      finished_at: ["completed", "failed", "cancelled"].includes(finalStatus) ? new Date().toISOString() : null,
      ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "backoff")),
    }).eq("id", job.id);
    return { job_id: job.id, status: finalStatus, ...counters };
  };

  const plan = await getPlan(job.organization_id);
  if (!plan.features.bulk) return finish("failed", { last_error: "Plan no longer includes bulk sourcing" });

  const target = job.requested_quantity - job.created_count - job.updated_count;
  if (target <= 0) return finish("completed");

  const providerKey = cursor.providers[cursor.index];
  if (!providerKey) return finish("completed", { exhausted: true });

  let p;
  try {
    p = await providerByKey(providerKey, job.organization_id, job.id);
  } catch (e) {
    if (e instanceof MissingCredentialsError) return finish("paused", { last_error: e.message });
    throw e;
  }
  if (p.row.config.allow_content_storage === false) {
    cursor.index++;
    return finish("running", { last_error: `${providerKey} skipped: terms do not allow storing results` });
  }

  try {
    const pageSize = Math.min(providerKey === "apollo" ? 100 : 20, Math.max(target, 10));
    const page = await p.adapter.searchCompanies!(p.ctx, filters, cursor.pages[providerKey] ?? null, pageSize);
    const records = (page.records as NormalizedCompany[]).filter((r) => passesAvailability(r, filters));

    for (const rec of records) {
      if (counters.created + counters.updated >= target) break;
      if (Date.now() - started > TIME_BUDGET_MS) break; // remaining records come again next page/tick via dedupe
      counters.processed++;
      const idem = `job:${job.id}:company:${rec.provider_key}:${rec.provider_record_id}`;
      const charge = await consumeCredits({
        orgId: job.organization_id, userId: job.created_by, action: "company_discovery", quantity: 1,
        idempotencyKey: idem, referenceType: "sourcing_job", referenceId: job.id,
      });
      if (!charge.ok) {
        counters.processed--;
        return finish("paused", { last_error: "Paused: not enough credits. Top up and resume." });
      }
      const res = await upsertCompany(rec, {
        orgId: job.organization_id, userId: job.created_by, jobId: job.id, campaignId: job.campaign_id,
        strategy, allowContentStorage: true, source: "job",
      });
      if (res.outcome === "created" || res.outcome === "updated") counters.credits += charge.replayed ? 0 : (charge.charged ?? 0);
      else await refundCredits(job.organization_id, idem, res.outcome === "failed" ? "save failed" : "duplicate");

      if (res.outcome === "created") counters.created++;
      else if (res.outcome === "updated") counters.updated++;
      else if (res.outcome === "duplicate_skipped") counters.duplicate++;
      else counters.failed++;

      await admin.from("sourcing_job_results").insert({
        organization_id: job.organization_id, job_id: job.id, company_id: res.id, provider_key: rec.provider_key,
        provider_record_id: rec.provider_record_id, outcome: res.outcome, error: res.error ?? null,
      });

      if (res.id && (res.outcome === "created" || res.outcome === "updated")) {
        if (options.find_contacts) counters.credits += await findContacts(job, res.id, rec, options.contacts_per_company ?? 2, !!options.verify_email);
        if (options.enrich) {
          const k = `job:${job.id}:enrich:${res.id}`;
          const c = await consumeCredits({ orgId: job.organization_id, userId: job.created_by, action: "ai_enrichment", quantity: 1, idempotencyKey: k, referenceType: "sourcing_job", referenceId: job.id });
          if (c.ok) {
            const r = await enrichCompany({ orgId: job.organization_id, userId: job.created_by, companyId: res.id, targetService: filters.target_service });
            if (!r.ok) await refundCredits(job.organization_id, k, "enrichment failed");
            else counters.credits += c.charged ?? 0;
          }
        }
        await scoreCompany(job.organization_id, res.id, filters);
      }
    }

    cursor.pages[providerKey] = page.next;
    if (page.next == null) cursor.index++;
    const reached = job.created_count + job.updated_count + counters.created + counters.updated >= job.requested_quantity;
    const exhausted = cursor.index >= cursor.providers.length;
    if (reached) return finish("completed");
    if (exhausted) return finish("completed", { exhausted: true, last_error: "Provider results exhausted before the requested quantity" });
    return finish("running", { attempts: 0, last_error: null });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof RateLimitedError) return finish("running", { last_error: msg, backoff: true });
    const attempts = job.attempts + 1;
    if (attempts >= job.max_attempts) return finish("failed", { attempts, last_error: msg });
    return finish("running", { attempts, last_error: msg, backoff: true });
  }
}

/** Decision-maker discovery for one company during a bulk job. Returns credits charged. */
async function findContacts(job: Job, companyId: string, company: NormalizedCompany, limit: number, verify: boolean): Promise<number> {
  const { usable } = await providersFor("contact_search", job.organization_id, { jobId: job.id });
  const filters = job.filters as SearchFilters;
  let credits = 0, found = 0;
  for (const p of usable) {
    if (found >= limit || !p.adapter.searchContacts) break;
    if (p.row.key === "hunter" && !company.domain) continue;
    try {
      const page = await p.adapter.searchContacts(p.ctx, {
        company: { domain: company.domain, name: company.name, provider_record_id: p.row.key === company.provider_key ? company.provider_record_id : null },
        designations: filters.designations,
      }, null, limit);
      for (const ct of page.records.slice(0, limit - found)) {
        const idem = `job:${job.id}:contact:${ct.provider_key}:${ct.provider_record_id}`;
        const charge = await consumeCredits({ orgId: job.organization_id, userId: job.created_by, action: "contact_discovery", quantity: 1, idempotencyKey: idem, referenceType: "sourcing_job", referenceId: job.id });
        if (!charge.ok) return credits;
        const r = await upsertContact(ct, companyId, { orgId: job.organization_id, userId: job.created_by, jobId: job.id, strategy: "update", allowContentStorage: true, source: "job" });
        if (r.outcome !== "created") { await refundCredits(job.organization_id, idem, r.outcome); continue; }
        credits += charge.charged ?? 0;
        found++;
        if (verify && ct.email && r.id) {
          const vk = `job:${job.id}:verify:${ct.email}`;
          const vc = await consumeCredits({ orgId: job.organization_id, userId: job.created_by, action: "email_verification", quantity: 1, idempotencyKey: vk });
          const v = await verifyEmail(ct.email, job.organization_id, vc.ok);
          if (vc.ok && !v.provider_charged) await refundCredits(job.organization_id, vk, "no provider check performed");
          else if (vc.ok) credits += vc.charged ?? 0;
          await admin.from("prospect_contacts").update({ email_status: v.status }).eq("id", r.id);
          await recordVerification({ orgId: job.organization_id, contactId: r.id, companyId, channel: "email", value: v.email, status: v.status, checks: v.checks, providerKey: v.provider_key });
        }
      }
    } catch (e) {
      console.warn("contact discovery failed", p.row.key, e instanceof Error ? e.message : e);
    }
  }
  return credits;
}
