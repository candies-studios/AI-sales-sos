// POST /ls-search — interactive company or decision-maker search across active providers.
// body: { filters, search_type?: 'company'|'contact', cursors?: {provider:cursor}, page_size?, providers?: string[],
//         idempotency_key, saved_search_id?, campaign_id? }
import { admin, audit, getContext } from "../_shared/context.ts";
import { handler, HttpError, json, optionalUuid, requireString } from "../_shared/http.ts";
import { describeFilters, validateFilters } from "../_shared/lib/filters.ts";
import { normalizeDomain } from "../_shared/lib/normalize.ts";
import type { NormalizedCompany, NormalizedContact } from "../_shared/lib/types.ts";
import { consumeCredits, refundCredits } from "../_shared/credits.ts";
import { passesAvailability } from "../_shared/pipeline.ts";
import { providersFor } from "../_shared/providers/registry.ts";
import { RateLimitedError } from "../_shared/providers/http.ts";

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  const v = validateFilters(body.filters);
  if (!v.ok) throw new HttpError(400, "invalid_filters", v.errors.join("; "), v.errors);
  const filters = v.filters;
  const searchType = body.search_type === "contact" ? "contact" : "company";
  const pageSize = Math.min(Math.max(Number(body.page_size) || 25, 1), 100);
  const idem = requireString(body, "idempotency_key", 100);
  const cursors = (body.cursors && typeof body.cursors === "object" ? body.cursors : {}) as Record<string, unknown>;
  const only = Array.isArray(body.providers) ? (body.providers as string[]) : undefined;
  const countries = filters.locations?.map((l) => l.country_iso2);

  if (filters.employee_ranges?.length && !ctx.plan.features.advanced_filters && (filters.designations?.length || filters.keywords?.length)) {
    // Starter plans get basic filters only; keep the rule simple and explicit.
    throw new HttpError(402, "plan_upgrade_required", "Combining size, keyword and designation filters requires the Growth plan or above.");
  }
  const cap = searchType === "company" ? "company_search" : "contact_search";
  const { usable, waiting } = await providersFor(cap, ctx.orgId, { only, country: countries });
  const providers = ctx.plan.features.multi_provider ? usable : usable.slice(0, 1);
  if (!providers.length) {
    return json(req, {
      results: [], next_cursors: {}, providers_used: [], waiting_providers: waiting,
      message: waiting.length ? "Search providers are configured but waiting for credentials." : "No active search provider for this search type.",
    });
  }

  const results: (NormalizedCompany | NormalizedContact)[] = [];
  const next: Record<string, unknown> = {};
  const errors: { provider: string; message: string }[] = [];
  let credits = 0;

  for (const p of providers) {
    if (cursors[p.row.key] === null) continue; // exhausted on previous page
    try {
      let page;
      if (searchType === "company") {
        page = await p.adapter.searchCompanies!(p.ctx, filters, cursors[p.row.key] ?? null, pageSize);
        page.records = (page.records as NormalizedCompany[]).filter((r) => passesAvailability(r, filters));
      } else {
        page = await p.adapter.searchContacts!(p.ctx, { designations: filters.designations, locations: filters.locations,
          company: filters.website ? { domain: normalizeDomain(filters.website) } : undefined }, cursors[p.row.key] ?? null, pageSize);
      }
      next[p.row.key] = page.next;
      if (!page.records.length) continue;

      const key = `${idem}:${p.row.key}:${JSON.stringify(cursors[p.row.key] ?? 1)}`;
      const charge = await consumeCredits({
        orgId: ctx.orgId, userId: ctx.userId, action: searchType === "company" ? "company_discovery" : "contact_discovery",
        quantity: page.records.length, idempotencyKey: key, referenceType: "search", metadata: { provider: p.row.key },
      });
      if (!charge.ok) {
        errors.push({ provider: p.row.key, message: charge.error === "insufficient_credits" ? `Not enough credits (needs ${charge.required})` : "No credit account" });
        next[p.row.key] = cursors[p.row.key] ?? undefined; // allow retry of same page after top-up
        continue;
      }
      credits += charge.charged ?? 0;
      // Hide raw payloads from the browser
      results.push(...page.records.map((r) => ({ ...r, raw: undefined, _storable: p.row.config.allow_content_storage !== false })));
    } catch (e) {
      errors.push({ provider: p.row.key, message: e instanceof RateLimitedError ? e.message : e instanceof Error ? e.message : String(e) });
    }
  }

  // Mark records already in the prospect database (domain / email match)
  const domains = [...new Set(results.map((r) => ("domain" in r ? r.domain : (r as NormalizedContact).company_domain)).filter(Boolean))] as string[];
  const emails = [...new Set(results.map((r) => ("email" in r ? r.email : undefined)).filter(Boolean))] as string[];
  const existing = new Map<string, string>();
  if (domains.length) {
    const { data } = await admin.from("prospect_companies").select("id, domain").eq("organization_id", ctx.orgId).in("domain", domains).is("archived_at", null);
    data?.forEach((d) => existing.set(`d:${d.domain}`, d.id));
  }
  if (emails.length) {
    const { data } = await admin.from("prospect_contacts").select("id, email").eq("organization_id", ctx.orgId).in("email", emails);
    data?.forEach((d) => existing.set(`e:${d.email}`, d.id));
  }
  const annotated = results.map((r, i) => {
    const dom = "domain" in r ? r.domain : (r as NormalizedContact).company_domain;
    const em = "email" in r ? r.email : undefined;
    return { ...r, _index: i, _existing_id: (em && existing.get(`e:${em}`)) || (searchType === "company" && dom && existing.get(`d:${dom}`)) || null };
  });

  const { data: search, error } = await admin.from("sourcing_searches").insert({
    organization_id: ctx.orgId, user_id: ctx.userId, search_type: searchType, filters,
    saved_search_id: optionalUuid(body, "saved_search_id") ?? null, campaign_id: optionalUuid(body, "campaign_id") ?? null,
    providers_used: providers.map((p) => p.row.key), result_count: annotated.length, credits_used: credits,
    status: errors.length ? (annotated.length ? "partial" : "failed") : "completed", errors, results: annotated, next_cursors: next,
  }).select("id").single();
  if (error) {
    // Couldn't cache results → refund so the user isn't charged for unusable output.
    for (const p of providers) await refundCredits(ctx.orgId, `${idem}:${p.row.key}:${JSON.stringify(cursors[p.row.key] ?? 1)}`, "search cache failed");
    throw new HttpError(500, "search_failed", error.message);
  }
  if (body.saved_search_id) {
    const { data: s } = await admin.from("saved_searches").select("run_count").eq("id", body.saved_search_id as string).eq("organization_id", ctx.orgId).maybeSingle();
    if (s) await admin.from("saved_searches").update({ last_run_at: new Date().toISOString(), run_count: s.run_count + 1 }).eq("id", body.saved_search_id as string);
  }
  await audit(ctx.orgId, ctx.userId, "search.run", { type: "sourcing_search", id: search.id }, { summary: describeFilters(filters), results: annotated.length, credits });

  return json(req, {
    search_id: search.id, results: annotated, next_cursors: next, providers_used: providers.map((p) => p.row.key),
    waiting_providers: waiting, errors, credits_used: credits,
  });
}));
