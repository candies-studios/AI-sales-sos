// POST /ls-score { company_ids?: uuid[], all?: boolean } — recompute transparent scores (no credits).
import { admin, audit, getContext } from "../_shared/context.ts";
import { handler, HttpError, json } from "../_shared/http.ts";
import { scoreCompany } from "../_shared/pipeline.ts";

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  let ids: string[] = Array.isArray(body.company_ids) ? (body.company_ids as string[]).slice(0, 500) : [];
  if (body.all === true) {
    if (!["owner", "admin", "manager"].includes(ctx.role)) throw new HttpError(403, "forbidden", "Only managers can rescore everything");
    const { data } = await admin.from("prospect_companies").select("id").eq("organization_id", ctx.orgId).is("archived_at", null).limit(2000);
    ids = (data ?? []).map((d) => d.id);
  }
  if (!ids.length) throw new HttpError(400, "invalid_input", "Pass company_ids or all=true");
  const { data: owned } = await admin.from("prospect_companies").select("id").eq("organization_id", ctx.orgId).in("id", ids);
  for (const { id } of owned ?? []) await scoreCompany(ctx.orgId, id);
  await audit(ctx.orgId, ctx.userId, "score.recompute", undefined, { count: owned?.length ?? 0 });
  return json(req, { rescored: owned?.length ?? 0 });
}));
