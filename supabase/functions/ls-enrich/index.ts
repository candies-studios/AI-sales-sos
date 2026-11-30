// POST /ls-enrich { company_ids: uuid[], target_service?, seller_context?, idempotency_key }
import { audit, getContext } from "../_shared/context.ts";
import { claudeConfigured } from "../_shared/claude.ts";
import { consumeCredits, refundCredits } from "../_shared/credits.ts";
import { enrichCompany } from "../_shared/enrichment.ts";
import { handler, HttpError, json, requireString, uuidList } from "../_shared/http.ts";
import { scoreCompany } from "../_shared/pipeline.ts";

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  if (!claudeConfigured()) throw new HttpError(503, "ai_not_configured", "AI enrichment is waiting for credentials (ANTHROPIC_API_KEY).");
  const ids = uuidList(body, "company_ids", 25);
  const idem = requireString(body, "idempotency_key", 100);
  const target = typeof body.target_service === "string" ? body.target_service.slice(0, 300) : null;
  const seller = typeof body.seller_context === "string" ? body.seller_context.slice(0, 1000) : null;

  const out: { company_id: string; ok: boolean; error?: string; enrichment_id?: string }[] = [];
  for (const id of ids) {
    const key = `${idem}:${id}`;
    const charge = await consumeCredits({ orgId: ctx.orgId, userId: ctx.userId, action: "ai_enrichment", quantity: 1, idempotencyKey: key, referenceType: "company", referenceId: id });
    if (!charge.ok) { out.push({ company_id: id, ok: false, error: "Not enough credits" }); continue; }
    const r = await enrichCompany({ orgId: ctx.orgId, userId: ctx.userId, companyId: id, targetService: target, sellerContext: seller });
    if (!r.ok) { await refundCredits(ctx.orgId, key, "enrichment failed"); out.push({ company_id: id, ok: false, error: r.error }); continue; }
    await scoreCompany(ctx.orgId, id);
    out.push({ company_id: id, ok: true, enrichment_id: r.enrichment.id });
  }
  await audit(ctx.orgId, ctx.userId, "ai.enrich", undefined, { count: ids.length, ok: out.filter((o) => o.ok).length });
  return json(req, { results: out });
}));
