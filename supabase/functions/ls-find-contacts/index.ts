// POST /ls-find-contacts
//  action 'discover' { company_id, designations?, limit? } — find decision-makers for a saved company
//  action 'reveal'   { contact_id }                         — reveal business email/phone via provider (extra credits)
import { admin, audit, getContext } from "../_shared/context.ts";
import { consumeCredits, refundCredits, requireCredits } from "../_shared/credits.ts";
import { handler, HttpError, json, requireString, requireUuid } from "../_shared/http.ts";
import type { NormalizedContact } from "../_shared/lib/types.ts";
import { scoreCompany, upsertContact } from "../_shared/pipeline.ts";
import { providerByKey, providersFor } from "../_shared/providers/registry.ts";

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  const action = requireString(body, "action", 20);

  if (action === "discover") {
    const companyId = requireUuid(body, "company_id");
    const limit = Math.min(Math.max(Number(body.limit) || 5, 1), 25);
    const designations = Array.isArray(body.designations) ? (body.designations as string[]).filter((d) => typeof d === "string").slice(0, 20) : undefined;
    const { data: company } = await admin.from("prospect_companies").select("id, name, domain").eq("id", companyId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!company) throw new HttpError(404, "not_found", "Company not found");
    const { data: sources } = await admin.from("prospect_sources").select("provider_key, provider_record_id").eq("company_id", companyId);

    const { usable, waiting } = await providersFor("contact_search", ctx.orgId);
    if (!usable.length) return json(req, { created: 0, contacts: [], waiting_providers: waiting, message: "No contact provider is ready." });

    const results: { provider: string; outcome: string; id: string | null; name: string }[] = [];
    const errors: string[] = [];
    let found = 0;
    for (const p of usable) {
      if (found >= limit) break;
      if (p.row.key === "hunter" && !company.domain) continue;
      const providerOrgId = sources?.find((s) => s.provider_key === p.row.key)?.provider_record_id ?? null;
      if (p.row.key === "apollo" && !providerOrgId && !company.domain) continue;
      try {
        const page = await p.adapter.searchContacts!(p.ctx, { company: { domain: company.domain, name: company.name, provider_record_id: providerOrgId }, designations }, null, limit);
        for (const ct of page.records.slice(0, limit - found)) {
          const idem = `discover:${companyId}:${ct.provider_key}:${ct.provider_record_id}`;
          const charge = await consumeCredits({ orgId: ctx.orgId, userId: ctx.userId, action: "contact_discovery", quantity: 1, idempotencyKey: idem, referenceType: "company", referenceId: companyId });
          if (!charge.ok) { errors.push("Not enough credits to save more contacts"); break; }
          const r = await upsertContact(ct, companyId, { orgId: ctx.orgId, userId: ctx.userId, strategy: "update", allowContentStorage: p.row.config.allow_content_storage !== false, source: "search" });
          if (r.outcome !== "created") await refundCredits(ctx.orgId, idem, r.outcome);
          else found++;
          results.push({ provider: p.row.key, outcome: r.outcome, id: r.id, name: ct.full_name });
        }
      } catch (e) {
        errors.push(`${p.row.key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    await scoreCompany(ctx.orgId, companyId);
    await audit(ctx.orgId, ctx.userId, "contacts.discover", { type: "company", id: companyId }, { found });
    return json(req, { created: found, contacts: results, errors, waiting_providers: waiting });
  }

  if (action === "reveal") {
    const contactId = requireUuid(body, "contact_id");
    const { data: contact } = await admin.from("prospect_contacts").select("*").eq("id", contactId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!contact) throw new HttpError(404, "not_found", "Contact not found");
    const { data: src } = await admin.from("prospect_sources").select("provider_key, provider_record_id").eq("contact_id", contactId);
    const revealable = src?.find((s) => s.provider_key === "apollo");
    if (!revealable) throw new HttpError(409, "not_revealable", "This contact did not come from a provider that supports contact reveal.");
    const p = await providerByKey("apollo", ctx.orgId);
    const idem = `reveal:${contactId}`;
    await requireCredits({ orgId: ctx.orgId, userId: ctx.userId, action: "contact_reveal", quantity: 1, idempotencyKey: idem, referenceType: "contact", referenceId: contactId });
    let revealed: NormalizedContact | null = null;
    try {
      revealed = await p.adapter.revealContact!(p.ctx, { provider_key: "apollo", provider_record_id: revealable.provider_record_id, full_name: contact.full_name });
    } catch (e) {
      await refundCredits(ctx.orgId, idem, "reveal failed");
      throw new HttpError(502, "provider_error", e instanceof Error ? e.message : String(e));
    }
    if (!revealed || (!revealed.email && !revealed.phone_e164)) {
      await refundCredits(ctx.orgId, idem, "no contact data available");
      return json(req, { revealed: false, message: "The provider has no business email or phone for this person." });
    }
    const r = await upsertContact(revealed, contact.company_id, { orgId: ctx.orgId, userId: ctx.userId, strategy: "update", allowContentStorage: true, source: "reveal" });
    if (contact.company_id) await scoreCompany(ctx.orgId, contact.company_id);
    await audit(ctx.orgId, ctx.userId, "contacts.reveal", { type: "contact", id: contactId });
    return json(req, { revealed: true, outcome: r.outcome });
  }

  throw new HttpError(400, "invalid_action", "action must be discover or reveal");
}));
