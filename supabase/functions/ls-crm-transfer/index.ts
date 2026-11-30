// POST /ls-crm-transfer
// { items: [{company_id, contact_id?}], pipeline_id?, stage_id?, assigned_to?, tags?: string[],
//   follow_up?: { title, due_at }, campaign_source? }
// Inserts through the user's own client so your CRM's RLS policies stay in force.
import { admin, audit, getContext } from "../_shared/context.ts";
import { CRM, findExistingCrmLead, toCrmActivity, toCrmLead, toCrmTask, type TransferInput } from "../_shared/crm-mapping.ts";
import { handler, HttpError, json } from "../_shared/http.ts";

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  if (!CRM.leadsTable) {
    throw new HttpError(503, "crm_not_configured", "CRM transfer is not configured. Set CRM_LEADS_TABLE and adapt _shared/crm-mapping.ts.");
  }
  const items = Array.isArray(body.items) ? (body.items as { company_id: string; contact_id?: string }[]).slice(0, 500) : [];
  if (!items.length) throw new HttpError(400, "invalid_input", "Select at least one prospect");
  const tags = Array.isArray(body.tags) ? (body.tags as string[]).filter((t) => typeof t === "string").slice(0, 20) : [];
  const followUp = body.follow_up as { title?: string; due_at?: string } | undefined;

  const out = { transferred: 0, already_in_crm: 0, failed: 0, errors: [] as string[] };
  for (const it of items) {
    const { data: company } = await admin.from("prospect_companies").select("*").eq("id", it.company_id).eq("organization_id", ctx.orgId).maybeSingle();
    if (!company) { out.failed++; out.errors.push(`${it.company_id}: not found`); continue; }
    const contact = it.contact_id
      ? (await admin.from("prospect_contacts").select("*").eq("id", it.contact_id).eq("organization_id", ctx.orgId).maybeSingle()).data
      : null;
    const target = contact ?? company;
    if (target.crm_record_id) { out.already_in_crm++; continue; }

    const { data: score } = await admin.from("prospect_scores").select("total, category").eq("company_id", company.id)
      .filter("contact_id", contact ? "eq" : "is", contact ? contact.id : null).maybeSingle();
    const input: TransferInput = {
      orgId: ctx.orgId, userId: ctx.userId, company, contact, score,
      pipelineId: (body.pipeline_id as string) ?? null, stageId: (body.stage_id as string) ?? null,
      assignedTo: (body.assigned_to as string) ?? null, tags, campaignSource: (body.campaign_source as string) ?? null,
    };

    try {
      let leadId = await findExistingCrmLead(ctx.db, input);
      const existed = !!leadId;
      if (!leadId) {
        const { data, error } = await ctx.db.from(CRM.leadsTable).insert(toCrmLead(input)).select("id").single();
        if (error) throw error;
        leadId = data.id as string;
        if (CRM.activitiesTable) await ctx.db.from(CRM.activitiesTable).insert(toCrmActivity(input, leadId));
        if (CRM.tasksTable && followUp?.title && followUp?.due_at) await ctx.db.from(CRM.tasksTable).insert(toCrmTask(input, leadId, followUp.due_at, followUp.title));
      }
      const now = new Date().toISOString();
      const table = contact ? "prospect_contacts" : "prospect_companies";
      await admin.from(table).update({ crm_record_id: leadId, crm_transferred_at: now, assigned_to: input.assignedTo ?? target.assigned_to }).eq("id", target.id);
      if (contact && !company.crm_transferred_at) await admin.from("prospect_companies").update({ crm_transferred_at: now }).eq("id", company.id);
      await admin.from("prospect_change_history").insert({
        organization_id: ctx.orgId, entity_type: contact ? "contact" : "company", entity_id: target.id, change_type: "crm_transfer",
        changed_by: ctx.userId, source: "crm", after: { crm_record_id: leadId, existing: existed },
      });
      existed ? out.already_in_crm++ : out.transferred++;
    } catch (e) {
      out.failed++;
      out.errors.push(`${company.name}: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
    }
  }
  await audit(ctx.orgId, ctx.userId, "crm.transfer", undefined, { ...out, errors: out.errors.slice(0, 10) });
  return json(req, out);
}));
