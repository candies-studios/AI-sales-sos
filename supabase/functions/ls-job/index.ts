// POST /ls-job — bulk sourcing job lifecycle.
// actions:
//   estimate { filters, requested_quantity, options?, name?, campaign_id?, idempotency_key } → creates job in 'pending_confirmation'
//   confirm  { job_id }  → queued (worker picks it up)
//   pause | resume | cancel | retry  { job_id }
import { admin, audit, getContext } from "../_shared/context.ts";
import { creditBalance, creditCost } from "../_shared/credits.ts";
import { handler, HttpError, json, optionalUuid, requireString, requireUuid } from "../_shared/http.ts";
import { describeFilters, validateFilters } from "../_shared/lib/filters.ts";
import { providersFor } from "../_shared/providers/registry.ts";

const TRANSITIONS: Record<string, { from: string[]; to: string }> = {
  confirm: { from: ["pending_confirmation"], to: "queued" },
  pause: { from: ["queued", "running"], to: "paused" },
  resume: { from: ["paused"], to: "queued" },
  cancel: { from: ["pending_confirmation", "queued", "running", "paused"], to: "cancelled" },
  retry: { from: ["failed"], to: "queued" },
};

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  const action = requireString(body, "action", 20);

  if (action === "estimate") {
    if (!ctx.plan.features.bulk) throw new HttpError(402, "plan_upgrade_required", "Bulk sourcing is available on the Growth plan and above.");
    const v = validateFilters(body.filters);
    if (!v.ok) throw new HttpError(400, "invalid_filters", v.errors.join("; "));
    const qty = Number(body.requested_quantity);
    if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, "invalid_input", "requested_quantity must be a positive integer");
    if (qty > ctx.plan.max_bulk_job_size) throw new HttpError(402, "plan_limit", `Your plan allows up to ${ctx.plan.max_bulk_job_size} records per job.`);
    const opt = (body.options ?? {}) as Record<string, unknown>;
    const options = {
      find_contacts: !!opt.find_contacts, contacts_per_company: Math.min(5, Math.max(1, Number(opt.contacts_per_company) || 2)),
      verify_email: !!opt.verify_email, enrich: !!opt.enrich,
      dedupe_strategy: ["skip", "update", "merge"].includes(opt.dedupe_strategy as string) ? opt.dedupe_strategy : "skip",
    };
    const idem = requireString(body, "idempotency_key", 100);
    const { data: dup } = await admin.from("sourcing_jobs").select("*").eq("organization_id", ctx.orgId).eq("idempotency_key", idem).maybeSingle();
    if (dup) return json(req, { job: dup, replayed: true });

    const { usable, waiting } = await providersFor("company_search", ctx.orgId, { country: v.filters.locations?.map((l) => l.country_iso2) });
    // Providers whose terms forbid storing content cannot feed bulk jobs.
    const bulkable = usable.filter((p) => p.row.config.allow_content_storage !== false);
    const excluded = usable.filter((p) => p.row.config.allow_content_storage === false).map((p) => ({ key: p.row.key, reason: "Provider terms do not allow storing results; usable in live search only" }));
    if (!bulkable.length) {
      throw new HttpError(409, "no_provider", "No provider can be used for bulk sourcing right now.", { waiting, excluded });
    }

    // Availability: ask the first provider for 1 record to read its total count (may cost a provider request).
    let available: number | null = null;
    try {
      const first = bulkable[0];
      const page = await first.adapter.searchCompanies!(first.ctx, v.filters, null, 1);
      available = page.total_available ?? null;
    } catch (e) {
      console.warn("availability estimate failed", e instanceof Error ? e.message : e);
    }
    const expected = available == null ? qty : Math.min(qty, available);
    const costs = {
      company: await creditCost("company_discovery"), contact: await creditCost("contact_discovery"),
      verify: await creditCost("email_verification"), enrich: await creditCost("ai_enrichment"),
    };
    const breakdown = {
      company_discovery: expected * costs.company,
      contact_discovery: options.find_contacts ? expected * options.contacts_per_company * costs.contact : 0,
      email_verification: options.verify_email && options.find_contacts ? expected * options.contacts_per_company * costs.verify : 0,
      ai_enrichment: options.enrich ? expected * costs.enrich : 0,
    };
    const estimatedCredits = Object.values(breakdown).reduce((a, b) => a + b, 0);
    const pageSize = bulkable[0].row.key === "apollo" ? 100 : 20;
    const providerCost = Math.ceil(expected / pageSize) * Number(bulkable[0].row.cost_per_request || 0);
    const balance = await creditBalance(ctx.orgId);

    const estimate = {
      available, expected_records: expected, breakdown, estimated_credits: estimatedCredits, balance,
      sufficient: balance >= estimatedCredits, estimated_provider_cost: providerCost,
      providers: bulkable.map((p) => p.row.key), waiting, excluded,
      notes: [
        available == null ? "The provider does not report total matches; the job stops when results run out." : null,
        available != null && available < qty ? `Only about ${available} matching records are available — the job will not pad results.` : null,
        "Credits are only charged for records actually saved; duplicates and failures are not charged.",
      ].filter(Boolean),
    };

    const { data: job, error } = await admin.from("sourcing_jobs").insert({
      organization_id: ctx.orgId, created_by: ctx.userId, campaign_id: optionalUuid(body, "campaign_id") ?? null,
      saved_search_id: optionalUuid(body, "saved_search_id") ?? null,
      name: typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : `Find ${qty} ${describeFilters(v.filters)}`,
      filters: v.filters, options, requested_quantity: qty, status: "pending_confirmation", estimate,
      estimated_credits: estimatedCredits, idempotency_key: idem,
      cursor: { providers: bulkable.map((p) => p.row.key), index: 0, pages: {} },
    }).select("*").single();
    if (error) throw new HttpError(500, "job_create_failed", error.message);
    await audit(ctx.orgId, ctx.userId, "job.estimate", { type: "sourcing_job", id: job.id }, { qty, estimatedCredits });
    return json(req, { job });
  }

  const t = TRANSITIONS[action];
  if (!t) throw new HttpError(400, "invalid_action", `Unknown action ${action}`);
  const jobId = requireUuid(body, "job_id");
  const { data: job } = await admin.from("sourcing_jobs").select("*").eq("id", jobId).eq("organization_id", ctx.orgId).maybeSingle();
  if (!job) throw new HttpError(404, "not_found", "Job not found");
  if (!t.from.includes(job.status)) throw new HttpError(409, "invalid_state", `Cannot ${action} a job that is ${job.status}`);
  if (action === "cancel" && job.created_by !== ctx.userId && !["owner", "admin", "manager"].includes(ctx.role)) {
    throw new HttpError(403, "forbidden", "Only the job owner or a manager can cancel it");
  }
  if (action === "confirm" && !job.estimate?.sufficient) {
    const bal = await creditBalance(ctx.orgId);
    if (bal < job.estimated_credits) {
      // allow partial runs: the worker pauses when credits run out
      if (body.allow_partial !== true) throw new HttpError(402, "insufficient_credits", `Estimated ${job.estimated_credits} credits; balance ${bal}. Confirm with allow_partial to run until credits run out.`);
    }
  }

  const patch: Record<string, unknown> = { status: t.to, locked_at: null, locked_by: null };
  if (action === "retry") Object.assign(patch, { attempts: 0, last_error: null });
  if (action === "cancel") patch.finished_at = new Date().toISOString();
  const { data: updated, error } = await admin.from("sourcing_jobs").update(patch).eq("id", jobId).eq("status", job.status).select("*").single();
  if (error) throw new HttpError(409, "conflict", "Job changed in the meantime; refresh and try again");
  await audit(ctx.orgId, ctx.userId, `job.${action}`, { type: "sourcing_job", id: jobId });
  return json(req, { job: updated });
}));
