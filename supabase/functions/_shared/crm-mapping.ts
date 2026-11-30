// =============================================================================
// CRM MAPPING — the ONLY file you edit to connect Lead Sourcing to your existing CRM.
// -----------------------------------------------------------------------------
// The module never creates its own CRM tables. Set these secrets to match your schema:
//   CRM_LEADS_TABLE          e.g. "leads"           (required to enable transfer)
//   CRM_TASKS_TABLE          e.g. "tasks"           (optional, for follow-up tasks)
//   CRM_ACTIVITIES_TABLE     e.g. "lead_activities" (optional, to log the transfer)
// Then adjust toCrmLead / duplicate lookup / toCrmTask below to your column names.
// =============================================================================
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export const CRM = {
  leadsTable: Deno.env.get("CRM_LEADS_TABLE") ?? null,
  tasksTable: Deno.env.get("CRM_TASKS_TABLE") ?? null,
  activitiesTable: Deno.env.get("CRM_ACTIVITIES_TABLE") ?? null,
};

export interface TransferInput {
  orgId: string;
  userId: string;
  // deno-lint-ignore no-explicit-any
  company: Record<string, any>;
  // deno-lint-ignore no-explicit-any
  contact: Record<string, any> | null;
  score: { total: number; category: string } | null;
  pipelineId?: string | null;
  stageId?: string | null;
  assignedTo?: string | null;
  tags?: string[];
  campaignSource?: string | null;
}

/** Map a prospect to a CRM lead row. ADAPT COLUMN NAMES to your CRM. */
export function toCrmLead(i: TransferInput): Record<string, unknown> {
  const c = i.company, p = i.contact;
  return {
    organization_id: i.orgId,
    name: p?.full_name ?? c.name,
    company_name: c.name,
    designation: p?.designation ?? null,
    email: p?.email ?? c.public_email ?? null,
    phone: p?.phone_e164 ?? c.phone_e164 ?? null,
    website: c.website ?? null,
    industry: c.industry ?? null,
    city: c.city ?? null,
    state: c.state ?? null,
    country: c.country_iso2 ?? null,
    pipeline_id: i.pipelineId ?? null,
    stage_id: i.stageId ?? null,
    assigned_to: i.assignedTo ?? null,
    tags: i.tags ?? [],
    source: "lead_sourcing",
    source_detail: { provider: p?.primary_source ?? c.primary_source, campaign: i.campaignSource ?? null, prospect_company_id: c.id, prospect_contact_id: p?.id ?? null },
    lead_score: i.score?.total ?? null,
    created_by: i.userId,
  };
}

/** Return an existing CRM lead id if this prospect is already in the CRM (prevents duplicates). */
export async function findExistingCrmLead(db: SupabaseClient, i: TransferInput): Promise<string | null> {
  if (!CRM.leadsTable) return null;
  const email = i.contact?.email ?? i.company.public_email;
  const phone = i.contact?.phone_e164 ?? i.company.phone_e164;
  const ors: string[] = [];
  if (email) ors.push(`email.eq.${email}`);
  if (phone) ors.push(`phone.eq.${phone}`);
  if (!ors.length) return null;
  const { data } = await db.from(CRM.leadsTable).select("id").eq("organization_id", i.orgId).or(ors.join(",")).limit(1).maybeSingle();
  return (data?.id as string) ?? null;
}

export function toCrmTask(i: TransferInput, leadId: string, due: string, title: string): Record<string, unknown> {
  return { organization_id: i.orgId, lead_id: leadId, title, due_at: due, assigned_to: i.assignedTo ?? i.userId, status: "open", created_by: i.userId };
}

export function toCrmActivity(i: TransferInput, leadId: string): Record<string, unknown> {
  return { organization_id: i.orgId, lead_id: leadId, type: "imported", description: `Imported from Lead Sourcing (${i.company.primary_source ?? "unknown source"})`, created_by: i.userId };
}
