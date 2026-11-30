// POST /ls-import — CSV/Excel rows (parsed in the browser) validated and saved server-side.
// { rows: Record<string,string>[], mapping: {column -> field}, default_country?: 'IN', dedupe_strategy?, campaign_id?,
//   lawful_basis_confirmed: true, file_name? }
import { audit, getContext } from "../_shared/context.ts";
import { handler, HttpError, json, optionalUuid } from "../_shared/http.ts";
import type { DedupeStrategy } from "../_shared/lib/dedupe.ts";
import { employeeRangeFor, normalizeDomain, normalizeEmail, normalizePhone, normalizeWebsite, splitName } from "../_shared/lib/normalize.ts";
import { validateCin, validateGstin, validateUdyam } from "../_shared/lib/registration.ts";
import { countryToIso2 } from "../_shared/lib/countries.ts";
import type { NormalizedCompany, NormalizedContact, Provenanced } from "../_shared/lib/types.ts";
import { scoreCompany, upsertCompany, upsertContact } from "../_shared/pipeline.ts";

const FIELDS = [
  "company_name", "website", "industry", "sub_industry", "description", "employee_count", "country", "state", "city", "district",
  "postal_code", "locality", "address", "company_phone", "company_email", "gstin", "cin", "udyam",
  "contact_name", "designation", "contact_email", "contact_phone", "profile_url",
] as const;
type Field = typeof FIELDS[number];

Deno.serve(handler(async (req, body) => {
  const ctx = await getContext(req);
  if (body.lawful_basis_confirmed !== true) {
    throw new HttpError(400, "lawful_basis_required", "Confirm you have a lawful basis to store and use this data before importing.");
  }
  const rows = Array.isArray(body.rows) ? body.rows as Record<string, unknown>[] : [];
  if (!rows.length) throw new HttpError(400, "invalid_input", "No rows to import");
  if (rows.length > 2000) throw new HttpError(400, "too_many_rows", "Import at most 2,000 rows per request (the UI batches larger files)");
  const mapping = (body.mapping ?? {}) as Record<string, Field>;
  if (!Object.values(mapping).includes("company_name")) throw new HttpError(400, "invalid_mapping", "Map a column to company_name");
  const defaultCountry = typeof body.default_country === "string" ? body.default_country.toUpperCase() : "IN";
  const strategy = (["skip", "update", "merge", "keep_separate"].includes(body.dedupe_strategy as string) ? body.dedupe_strategy : "skip") as DedupeStrategy;
  const campaignId = optionalUuid(body, "campaign_id") ?? null;
  const batchId = crypto.randomUUID();

  const out = { created: 0, updated: 0, duplicate_skipped: 0, failed: 0, contacts_created: 0, row_errors: [] as { row: number; error: string }[] };
  const touched = new Set<string>();

  for (const [i, raw] of rows.entries()) {
    const r: Partial<Record<Field, string>> = {};
    for (const [col, field] of Object.entries(mapping)) {
      if (!FIELDS.includes(field)) continue;
      const v = raw[col];
      if (v !== undefined && v !== null && String(v).trim()) r[field] = String(v).trim().slice(0, 2000);
    }
    if (!r.company_name) { out.failed++; out.row_errors.push({ row: i + 2, error: "Missing company name" }); continue; }
    const country = countryToIso2(r.country) ?? defaultCountry;
    const warnings: string[] = [];

    const registration: Record<string, Provenanced<string>> = {};
    // Registration IDs: stored only if the format is valid, always marked as user-provided & unverified.
    if (r.gstin) { const g = validateGstin(r.gstin); g.valid ? registration.gstin = { value: r.gstin.toUpperCase(), source: "user", verified: false } : warnings.push(`GSTIN ignored: ${g.reason}`); }
    if (r.cin) { const c = validateCin(r.cin); c.valid ? registration.cin = { value: r.cin.toUpperCase(), source: "user", verified: false } : warnings.push(`CIN ignored: ${c.reason}`); }
    if (r.udyam) { const u = validateUdyam(r.udyam); u.valid ? registration.udyam = { value: r.udyam.toUpperCase(), source: "user", verified: false } : warnings.push(`Udyam ignored: ${u.reason}`); }

    const phone = r.company_phone ? normalizePhone(r.company_phone, country) : null;
    if (r.company_phone && !phone?.e164) warnings.push(`Company phone not saved: ${phone?.reason}`);
    const emp = r.employee_count ? parseInt(r.employee_count.replace(/[^\d]/g, ""), 10) : undefined;

    const company: NormalizedCompany = {
      provider_key: "csv_import", provider_record_id: `${batchId}:${i}`,
      name: r.company_name, domain: normalizeDomain(r.website ?? r.company_email) ?? undefined, website: normalizeWebsite(r.website) ?? undefined,
      industry: r.industry, sub_industry: r.sub_industry, description: r.description,
      employee_count: Number.isFinite(emp) ? emp : undefined, employee_range: employeeRangeFor(emp),
      country_iso2: country, state: r.state, city: r.city, district: r.district, postal_code: r.postal_code, locality: r.locality, address: r.address,
      phone_raw: r.company_phone, phone_e164: phone?.e164 ?? undefined, public_email: normalizeEmail(r.company_email) ?? undefined,
      registration,
    };
    if (country === "IN" && r.postal_code && !/^[1-9]\d{5}$/.test(r.postal_code)) warnings.push("PIN code is not 6 digits");

    const res = await upsertCompany(company, { orgId: ctx.orgId, userId: ctx.userId, campaignId, strategy, allowContentStorage: true, source: "import" });
    out[res.outcome]++;
    if (res.error) out.row_errors.push({ row: i + 2, error: res.error });
    if (!res.id) continue;
    touched.add(res.id);

    if (r.contact_name) {
      const cp = r.contact_phone ? normalizePhone(r.contact_phone, country) : null;
      const contact: NormalizedContact = {
        provider_key: "csv_import", provider_record_id: `${batchId}:${i}:contact`,
        full_name: r.contact_name, ...splitName(r.contact_name), designation: r.designation,
        email: normalizeEmail(r.contact_email) ?? undefined, email_origin: "user", email_status: "unverified",
        phone_raw: r.contact_phone, phone_e164: cp?.e164 ?? undefined, profile_url: r.profile_url, country_iso2: country, city: r.city,
      };
      const cr = await upsertContact(contact, res.id, { orgId: ctx.orgId, userId: ctx.userId, strategy: strategy === "keep_separate" ? "skip" : strategy, allowContentStorage: true, source: "import" });
      if (cr.outcome === "created") out.contacts_created++;
    }
    if (warnings.length) out.row_errors.push({ row: i + 2, error: warnings.join("; ") });
  }
  for (const id of touched) await scoreCompany(ctx.orgId, id);
  await audit(ctx.orgId, ctx.userId, "import.csv", undefined, { file: body.file_name ?? null, rows: rows.length, ...out, row_errors: out.row_errors.length });
  return json(req, out);
}));
