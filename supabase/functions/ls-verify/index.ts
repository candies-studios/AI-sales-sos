// POST /ls-verify { contact_ids?: uuid[], company_ids?: uuid[], channels: ('email'|'phone')[], use_provider?: boolean, idempotency_key }
// Local checks are free. Provider checks cost 'email_verification' credits and are refunded if no provider ran.
import { admin, audit, getContext } from "../_shared/context.ts";
import { consumeCredits, refundCredits } from "../_shared/credits.ts";
import { handler, HttpError, json, requireString } from "../_shared/http.ts";
import { scoreCompany } from "../_shared/pipeline.ts";
import { recordVerification, verifyEmail, verifyPhone } from "../_shared/verification.ts";

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  const idem = requireString(body, "idempotency_key", 100);
  const channels = Array.isArray(body.channels) ? (body.channels as string[]).filter((c) => c === "email" || c === "phone") : ["email", "phone"];
  const useProvider = body.use_provider !== false;
  const contactIds = Array.isArray(body.contact_ids) ? (body.contact_ids as string[]).slice(0, 200) : [];
  const companyIds = Array.isArray(body.company_ids) ? (body.company_ids as string[]).slice(0, 200) : [];
  if (!contactIds.length && !companyIds.length) throw new HttpError(400, "invalid_input", "Pass contact_ids or company_ids");

  const { data: contacts } = contactIds.length
    ? await admin.from("prospect_contacts").select("id, company_id, email, phone_raw, phone_e164, country_iso2").eq("organization_id", ctx.orgId).in("id", contactIds)
    : { data: [] };
  const { data: companies } = companyIds.length
    ? await admin.from("prospect_companies").select("id, public_email, phone_raw, phone_e164, country_iso2").eq("organization_id", ctx.orgId).in("id", companyIds)
    : { data: [] };

  const results: unknown[] = [];
  const touched = new Set<string>();

  const doEmail = async (email: string, ref: { contactId?: string; companyId?: string | null }) => {
    const key = `${idem}:email:${email}`;
    const charge = useProvider ? await consumeCredits({ orgId: ctx.orgId, userId: ctx.userId, action: "email_verification", quantity: 1, idempotencyKey: key }) : { ok: false };
    const v = await verifyEmail(email, ctx.orgId, !!charge.ok);
    if (charge.ok && !v.provider_charged) await refundCredits(ctx.orgId, key, "no provider check performed");
    await recordVerification({ orgId: ctx.orgId, contactId: ref.contactId, companyId: ref.companyId, channel: "email", value: v.email, status: v.status, checks: v.checks, providerKey: v.provider_key });
    return v;
  };
  const doPhone = async (raw: string, country: string, ref: { contactId?: string; companyId?: string | null }) => {
    const v = await verifyPhone(raw, country, ctx.orgId);
    await recordVerification({ orgId: ctx.orgId, contactId: ref.contactId, companyId: ref.companyId, channel: "phone", value: v.e164 ?? raw, status: v.status, checks: v.checks, providerKey: v.provider_key });
    return v;
  };

  for (const c of contacts ?? []) {
    const patch: Record<string, unknown> = {};
    const r: Record<string, unknown> = { contact_id: c.id };
    if (channels.includes("email") && c.email) { const v = await doEmail(c.email, { contactId: c.id, companyId: c.company_id }); patch.email_status = v.status; r.email = v; }
    if (channels.includes("phone") && (c.phone_e164 || c.phone_raw)) {
      const v = await doPhone(c.phone_e164 ?? c.phone_raw, c.country_iso2 ?? "IN", { contactId: c.id, companyId: c.company_id });
      patch.phone_status = v.status; if (v.e164) patch.phone_e164 = v.e164; r.phone = v;
    }
    if (Object.keys(patch).length) await admin.from("prospect_contacts").update(patch).eq("id", c.id);
    if (c.company_id) touched.add(c.company_id);
    results.push(r);
  }
  for (const c of companies ?? []) {
    const patch: Record<string, unknown> = { last_verified_at: new Date().toISOString() };
    const r: Record<string, unknown> = { company_id: c.id };
    if (channels.includes("email") && c.public_email) { const v = await doEmail(c.public_email, { companyId: c.id }); patch.email_status = v.status; r.email = v; }
    if (channels.includes("phone") && (c.phone_e164 || c.phone_raw)) {
      const v = await doPhone(c.phone_e164 ?? c.phone_raw, c.country_iso2 ?? "IN", { companyId: c.id });
      patch.phone_status = v.status; if (v.e164) patch.phone_e164 = v.e164; r.phone = v;
    }
    await admin.from("prospect_companies").update(patch).eq("id", c.id);
    touched.add(c.id);
    results.push(r);
  }
  for (const id of touched) await scoreCompany(ctx.orgId, id);
  await audit(ctx.orgId, ctx.userId, "verify.run", undefined, { contacts: contacts?.length ?? 0, companies: companies?.length ?? 0, channels });
  return json(req, { results });
}));
