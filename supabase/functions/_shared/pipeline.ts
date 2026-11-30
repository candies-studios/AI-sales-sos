// Persistence pipeline: normalise → dedupe → insert/merge → provenance → change history → score.
import { admin } from "./context.ts";
import { companyKeys, type DedupeStrategy, matchCompany, type MatchCandidate, safeMergePatch } from "./lib/dedupe.ts";
import { normalizeCompanyName, normalizeDomain, normalizeEmail } from "./lib/normalize.ts";
import { icpFromFilters, scoreProspect } from "./lib/scoring.ts";
import type { IcpDefinition, NormalizedCompany, NormalizedContact, ScoringWeights, SearchFilters } from "./lib/types.ts";

export type Outcome = "created" | "updated" | "duplicate_skipped" | "failed";

export interface UpsertResult {
  id: string | null;
  outcome: Outcome;
  matched_on?: string[];
  possible_duplicate_of?: string;
  error?: string;
}

interface UpsertOpts {
  orgId: string;
  userId?: string | null;
  jobId?: string | null;
  campaignId?: string | null;
  strategy: DedupeStrategy;
  allowContentStorage: boolean;
  source?: string; // 'search' | 'job' | 'import' | 'manual'
}

// Fields that only a provider/user record can fill — never AI.
function companyRow(c: NormalizedCompany, allowStorage: boolean) {
  if (!allowStorage) {
    // Provider terms forbid storing content: keep only the reference and the display name.
    return { name: c.name, country_iso2: c.country_iso2 ?? null, primary_source: c.provider_key };
  }
  return {
    name: c.name,
    domain: normalizeDomain(c.domain ?? c.website) ?? null,
    website: c.website ?? null,
    industry: c.industry ?? null,
    sub_industry: c.sub_industry ?? null,
    description: c.description ?? null,
    keywords: c.keywords ?? [],
    employee_count: c.employee_count ?? null,
    employee_range: c.employee_range ?? null,
    founded_year: c.founded_year ?? null,
    country_iso2: c.country_iso2 ?? null,
    state: c.state ?? null,
    city: c.city ?? null,
    district: c.district ?? null,
    postal_code: c.postal_code ?? null,
    locality: c.locality ?? null,
    address: c.address ?? null,
    phone_raw: c.phone_raw ?? null,
    phone_e164: c.phone_e164 ?? null,
    phone_status: c.phone_e164 ? "valid_format" : "unverified",
    public_email: normalizeEmail(c.public_email) ?? null,
    social_profiles: c.social_profiles ?? {},
    registration: c.registration ?? {},
    primary_source: c.provider_key,
  };
}

async function findCompanyCandidates(orgId: string, c: NormalizedCompany): Promise<MatchCandidate[]> {
  const keys = companyKeys({ ...c });
  const ors: string[] = [];
  if (keys.domain) ors.push(`domain.eq.${keys.domain}`);
  if (keys.phone_e164) ors.push(`phone_e164.eq.${keys.phone_e164}`);
  if (keys.email) ors.push(`public_email.eq.${keys.email}`);
  if (keys.normalized_name) ors.push(`normalized_name.eq."${keys.normalized_name.replace(/"/g, "")}"`);

  const ids = new Set<string>();
  const { data: src } = await admin.from("prospect_sources").select("company_id")
    .eq("organization_id", orgId).eq("provider_key", c.provider_key).eq("provider_record_id", c.provider_record_id).maybeSingle();
  if (src?.company_id) ids.add(src.company_id);

  let q = admin.from("prospect_companies")
    .select("id, domain, normalized_name, phone_e164, public_email, city, registration")
    .eq("organization_id", orgId).is("archived_at", null).limit(20);
  if (ors.length || ids.size) {
    const or = [...ors, ...(ids.size ? [`id.in.(${[...ids].join(",")})`] : [])].join(",");
    q = q.or(or);
  } else return [];
  const { data } = await q;
  return (data ?? []).map((r) => ({
    ...r,
    provider_ids: ids.has(r.id) ? [{ key: c.provider_key, id: c.provider_record_id }] : [],
  })) as MatchCandidate[];
}

async function history(orgId: string, type: "company" | "contact", id: string, change: string, userId: string | null | undefined, source: string | undefined, before: unknown, after: unknown) {
  await admin.from("prospect_change_history").insert({
    organization_id: orgId, entity_type: type, entity_id: id, change_type: change,
    changed_by: userId ?? null, source: source ?? null, before, after,
  });
}

async function linkSource(orgId: string, rec: { provider_key: string; provider_record_id: string; raw?: unknown }, ids: { company_id?: string | null; contact_id?: string | null }, jobId?: string | null, provenance: Record<string, string> = {}) {
  await admin.from("prospect_sources").upsert({
    organization_id: orgId, company_id: ids.company_id ?? null, contact_id: ids.contact_id ?? null,
    provider_key: rec.provider_key, provider_record_id: rec.provider_record_id, job_id: jobId ?? null,
    raw: rec.raw ?? null, field_provenance: provenance, fetched_at: new Date().toISOString(),
  }, { onConflict: "organization_id,provider_key,provider_record_id" });
}

export async function upsertCompany(c: NormalizedCompany, o: UpsertOpts): Promise<UpsertResult> {
  try {
    const row = companyRow(c, o.allowContentStorage);
    const provenance = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)).map(([k]) => [k, c.provider_key]));
    const candidates = await findCompanyCandidates(o.orgId, c);
    const match = matchCompany(companyKeys({ ...c }), candidates, c.city);

    if (match && match.confidence !== "possible") {
      if (o.strategy === "skip") {
        await linkSource(o.orgId, c, { company_id: match.id }, o.jobId, provenance);
        return { id: match.id, outcome: "duplicate_skipped", matched_on: match.matched_on };
      }
      if (o.strategy === "update" || o.strategy === "merge") {
        const { data: existing } = await admin.from("prospect_companies").select("*").eq("id", match.id).single();
        // update = fill empty fields only. merge = same, plus union of keywords/social/registration.
        const incoming: Record<string, unknown> = { ...row };
        if (o.strategy === "merge" && existing) {
          incoming.keywords = [...new Set([...(existing.keywords ?? []), ...((row as { keywords?: string[] }).keywords ?? [])])];
          incoming.social_profiles = { ...((row as { social_profiles?: object }).social_profiles ?? {}), ...(existing.social_profiles ?? {}) };
          incoming.registration = { ...((row as { registration?: object }).registration ?? {}), ...(existing.registration ?? {}) };
        }
        const overwrite = o.strategy === "merge" ? ["keywords", "social_profiles", "registration"] : [];
        const { patch, changed } = safeMergePatch(existing ?? {}, incoming, overwrite);
        if (changed.length) {
          await admin.from("prospect_companies").update(patch).eq("id", match.id);
          await history(o.orgId, "company", match.id, o.strategy === "merge" ? "merge" : "update", o.userId, o.source,
            Object.fromEntries(changed.map((k) => [k, existing?.[k as string]])), patch);
        }
        await linkSource(o.orgId, c, { company_id: match.id }, o.jobId, provenance);
        return { id: match.id, outcome: changed.length ? "updated" : "duplicate_skipped", matched_on: match.matched_on };
      }
      // keep_separate: allowed unless the domain is identical (unique per org)
      if (match.matched_on.includes("domain")) {
        await linkSource(o.orgId, c, { company_id: match.id }, o.jobId, provenance);
        return { id: match.id, outcome: "duplicate_skipped", matched_on: match.matched_on, error: "Same domain cannot be kept separate" };
      }
    }

    const { data: inserted, error } = await admin.from("prospect_companies").insert({
      ...row, organization_id: o.orgId, created_by: o.userId ?? null, campaign_id: o.campaignId ?? null,
    }).select("id").single();
    if (error) {
      // Race: another worker inserted the same domain in between — treat as duplicate.
      if (error.code === "23505" && (row as { domain?: string }).domain) {
        const { data: ex } = await admin.from("prospect_companies").select("id").eq("organization_id", o.orgId).eq("domain", (row as { domain: string }).domain).is("archived_at", null).maybeSingle();
        if (ex) { await linkSource(o.orgId, c, { company_id: ex.id }, o.jobId, provenance); return { id: ex.id, outcome: "duplicate_skipped", matched_on: ["domain"] }; }
      }
      return { id: null, outcome: "failed", error: error.message };
    }
    await linkSource(o.orgId, c, { company_id: inserted.id }, o.jobId, provenance);
    await history(o.orgId, "company", inserted.id, o.source === "import" ? "import" : "create", o.userId, o.source, null, { name: c.name, source: c.provider_key });
    return { id: inserted.id, outcome: "created", possible_duplicate_of: match?.confidence === "possible" ? match.id : undefined };
  } catch (e) {
    return { id: null, outcome: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

export async function upsertContact(ct: NormalizedContact, companyId: string | null, o: UpsertOpts): Promise<UpsertResult> {
  try {
    const email = normalizeEmail(ct.email);
    // Provider "inferred" emails (pattern guesses) are never stored as contact emails.
    const storeEmail = email && ct.email_origin !== "inferred" ? email : null;
    const row = o.allowContentStorage ? {
      full_name: ct.full_name, first_name: ct.first_name ?? null, last_name: ct.last_name ?? null,
      designation: ct.designation ?? null, seniority: ct.seniority ?? null, department: ct.department ?? null,
      email: storeEmail, email_status: storeEmail ? (ct.email_status === "verified" ? "unverified" : ct.email_status ?? "unverified") : "unverified",
      email_origin: storeEmail ? (ct.email_origin ?? "provider") : null,
      phone_raw: ct.phone_raw ?? null, phone_e164: ct.phone_e164 ?? null, phone_status: ct.phone_e164 ? "valid_format" : "unverified",
      profile_url: ct.profile_url ?? null, country_iso2: ct.country_iso2 ?? null, city: ct.city ?? null, primary_source: ct.provider_key,
    } : { full_name: ct.full_name, designation: ct.designation ?? null, primary_source: ct.provider_key };

    // Match: provider id → email → same name at same company
    let existingId: string | null = null;
    const { data: src } = await admin.from("prospect_sources").select("contact_id")
      .eq("organization_id", o.orgId).eq("provider_key", ct.provider_key).eq("provider_record_id", ct.provider_record_id).maybeSingle();
    existingId = src?.contact_id ?? null;
    if (!existingId && storeEmail) {
      const { data } = await admin.from("prospect_contacts").select("id").eq("organization_id", o.orgId).eq("email", storeEmail).is("archived_at", null).maybeSingle();
      existingId = data?.id ?? null;
    }
    if (!existingId && companyId) {
      const { data } = await admin.from("prospect_contacts").select("id, full_name").eq("company_id", companyId).is("archived_at", null);
      const n = ct.full_name.toLowerCase().replace(/\s+/g, " ").trim();
      existingId = data?.find((d) => d.full_name.toLowerCase().replace(/\s+/g, " ").trim() === n)?.id ?? null;
    }

    if (existingId) {
      if (o.strategy === "skip") {
        await linkSource(o.orgId, ct, { contact_id: existingId, company_id: companyId }, o.jobId);
        return { id: existingId, outcome: "duplicate_skipped" };
      }
      const { data: existing } = await admin.from("prospect_contacts").select("*").eq("id", existingId).single();
      const { patch, changed } = safeMergePatch(existing ?? {}, { ...row, company_id: companyId } as Record<string, unknown>);
      if (changed.length) {
        await admin.from("prospect_contacts").update(patch).eq("id", existingId);
        await history(o.orgId, "contact", existingId, "update", o.userId, o.source, Object.fromEntries(changed.map((k) => [k, existing?.[k as string]])), patch);
      }
      await linkSource(o.orgId, ct, { contact_id: existingId, company_id: companyId }, o.jobId);
      return { id: existingId, outcome: changed.length ? "updated" : "duplicate_skipped" };
    }

    const { data: inserted, error } = await admin.from("prospect_contacts").insert({
      ...row, organization_id: o.orgId, company_id: companyId, created_by: o.userId ?? null,
    }).select("id").single();
    if (error) return { id: null, outcome: error.code === "23505" ? "duplicate_skipped" : "failed", error: error.message };
    await linkSource(o.orgId, ct, { contact_id: inserted.id, company_id: companyId }, o.jobId);
    await history(o.orgId, "contact", inserted.id, "create", o.userId, o.source, null, { full_name: ct.full_name, source: ct.provider_key });
    return { id: inserted.id, outcome: "created" };
  } catch (e) {
    return { id: null, outcome: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

/** Find or create the company a contact belongs to (used for contact-first searches). */
export async function ensureCompanyForContact(ct: NormalizedContact, o: UpsertOpts): Promise<string | null> {
  if (!ct.company_name && !ct.company_domain) return null;
  const r = await upsertCompany({
    provider_key: ct.provider_key,
    provider_record_id: ct.company_provider_record_id ?? `domain:${ct.company_domain ?? normalizeCompanyName(ct.company_name)}`,
    name: ct.company_name ?? ct.company_domain!, domain: ct.company_domain, website: ct.company_domain ? `https://${ct.company_domain}` : undefined,
    country_iso2: ct.country_iso2, city: ct.city,
  }, { ...o, strategy: "update" });
  return r.id;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------
export async function loadScoringProfile(orgId: string, fallbackFilters?: SearchFilters): Promise<{ id: string | null; icp: IcpDefinition; weights: Partial<ScoringWeights> }> {
  const { data } = await admin.from("scoring_profiles").select("id, icp, weights").eq("organization_id", orgId).eq("is_default", true).maybeSingle();
  if (data && Object.keys(data.icp ?? {}).length) return { id: data.id, icp: data.icp, weights: data.weights };
  return { id: data?.id ?? null, icp: fallbackFilters ? icpFromFilters(fallbackFilters) : {}, weights: data?.weights ?? {} };
}

export async function scoreCompany(orgId: string, companyId: string, fallbackFilters?: SearchFilters) {
  const profile = await loadScoringProfile(orgId, fallbackFilters);
  const { data: c } = await admin.from("prospect_companies").select("*").eq("id", companyId).single();
  if (!c) return;
  const { data: contacts } = await admin.from("prospect_contacts").select("id, designation, seniority, email, email_status, phone_e164, phone_status, profile_url")
    .eq("company_id", companyId).is("archived_at", null);
  const { count: sourceCount } = await admin.from("prospect_sources").select("id", { count: "exact", head: true }).eq("company_id", companyId);
  const companyInput = { ...c, source_count: sourceCount ?? 1 };

  const rows = [null, ...(contacts ?? [])].map((ct) => {
    const s = scoreProspect(companyInput, ct, profile.icp, profile.weights);
    return {
      organization_id: orgId, company_id: companyId, contact_id: ct?.id ?? null, scoring_profile_id: profile.id,
      total: s.total, category: s.category, icp_fit: s.icp_fit, contact_completeness: s.contact_completeness,
      data_confidence: s.data_confidence, buying_intent: s.buying_intent, breakdown: s.breakdown, weights: s.weights,
      computed_at: new Date().toISOString(),
    };
  });
  // Unique index is on an expression, so replace rows explicitly.
  await admin.from("prospect_scores").delete().eq("company_id", companyId);
  await admin.from("prospect_scores").insert(rows);
  const best = rows.reduce((a, b) => (b.data_confidence > a.data_confidence ? b : a), rows[0]);
  await admin.from("prospect_companies").update({ data_confidence: best.data_confidence }).eq("id", companyId);
}

/** Apply "contact availability" filters after fetching (providers rarely support them natively). */
export function passesAvailability(c: NormalizedCompany, f: SearchFilters): boolean {
  if (f.require_website && !c.website) return false;
  if (f.require_phone && !c.phone_e164) return false;
  if (f.require_email && !c.public_email) return false;
  return true;
}
