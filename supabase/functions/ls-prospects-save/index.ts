// POST /ls-prospects-save — persist selected results from a cached search (never from browser-supplied data).
// body: { search_id, indexes: number[], dedupe_strategy?: 'skip'|'update'|'merge'|'keep_separate', campaign_id? }
import { admin, audit, getContext } from "../_shared/context.ts";
import { handler, HttpError, json, optionalUuid, requireUuid } from "../_shared/http.ts";
import type { DedupeStrategy } from "../_shared/lib/dedupe.ts";
import type { NormalizedCompany, NormalizedContact, SearchFilters } from "../_shared/lib/types.ts";
import { ensureCompanyForContact, scoreCompany, upsertCompany, upsertContact } from "../_shared/pipeline.ts";

const STRATEGIES: DedupeStrategy[] = ["skip", "update", "merge", "keep_separate"];

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  const searchId = requireUuid(body, "search_id");
  const indexes = Array.isArray(body.indexes) ? (body.indexes as number[]).filter((n) => Number.isInteger(n) && n >= 0) : [];
  if (!indexes.length || indexes.length > 500) throw new HttpError(400, "invalid_input", "Select between 1 and 500 results");
  const strategy = STRATEGIES.includes(body.dedupe_strategy as DedupeStrategy) ? body.dedupe_strategy as DedupeStrategy : "skip";
  const campaignId = optionalUuid(body, "campaign_id") ?? null;

  const { data: search } = await admin.from("sourcing_searches").select("id, search_type, filters, results, results_expire_at")
    .eq("id", searchId).eq("organization_id", ctx.orgId).maybeSingle();
  if (!search) throw new HttpError(404, "not_found", "Search not found");
  if (!search.results || new Date(search.results_expire_at) < new Date()) throw new HttpError(410, "expired", "These results have expired — run the search again");

  const all = search.results as (NormalizedCompany & NormalizedContact & { _index: number; _storable: boolean })[];
  const picked = indexes.map((i) => all.find((r) => r._index === i)).filter(Boolean) as typeof all;

  const summary = { created: 0, updated: 0, duplicate_skipped: 0, failed: 0, company_ids: [] as string[], errors: [] as string[] };
  for (const r of picked) {
    const opts = { orgId: ctx.orgId, userId: ctx.userId, campaignId, strategy, allowContentStorage: r._storable !== false, source: "search" };
    let companyId: string | null = null;
    let res;
    if (search.search_type === "company") {
      res = await upsertCompany(r, opts);
      companyId = res.id;
    } else {
      companyId = await ensureCompanyForContact(r, opts);
      res = await upsertContact(r, companyId, opts);
    }
    summary[res.outcome]++;
    if (res.error) summary.errors.push(`${r.name ?? r.full_name}: ${res.error}`);
    if (companyId && !summary.company_ids.includes(companyId)) summary.company_ids.push(companyId);
  }

  // Campaign tagging for existing records that were skipped as duplicates
  if (campaignId && summary.company_ids.length) {
    await admin.from("prospect_companies").update({ campaign_id: campaignId }).in("id", summary.company_ids).is("campaign_id", null);
  }
  for (const id of summary.company_ids) await scoreCompany(ctx.orgId, id, search.filters as SearchFilters);

  await audit(ctx.orgId, ctx.userId, "prospects.save", { type: "sourcing_search", id: searchId }, { ...summary, company_ids: undefined, strategy });
  return json(req, summary);
}));
