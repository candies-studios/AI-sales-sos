// Apollo.io adapter — https://docs.apollo.io
//  company search : POST /mixed_companies/search          (consumes Apollo credits)
//  people search  : POST /mixed_people/api_search         (no Apollo credits; no emails/phones; master key)
//  reveal         : POST /people/match                    (consumes Apollo credits)
import type { NormalizedCompany, NormalizedContact, SearchFilters } from "../lib/types.ts";
import { employeeRangeFor, normalizeDomain, normalizePhone, normalizeWebsite, splitName } from "../lib/normalize.ts";
import { countryToIso2, locationString } from "../lib/countries.ts";
import { providerFetch } from "./http.ts";
import type { CallContext, ContactQuery, Page, SourcingProvider } from "./types.ts";

const RANGE_MAP: Record<string, string> = {
  "1-10": "1,10", "11-50": "11,50", "51-200": "51,200", "201-500": "201,500",
  "501-1000": "501,1000", "1001-5000": "1001,5000", "5001+": "5001,1000000",
};

const base = (ctx: CallContext) => ctx.provider.base_url ?? "https://api.apollo.io/api/v1";
const headers = (ctx: CallContext) => ({ "x-api-key": ctx.apiKey, "Cache-Control": "no-cache" });

// deno-lint-ignore no-explicit-any
type Any = any;

export function mapApolloOrg(o: Any, keepRaw: boolean): NormalizedCompany {
  const country = countryToIso2(o.country);
  const phone = o.sanitized_phone || o.phone || o.primary_phone?.sanitized_number || o.primary_phone?.number;
  const p = phone ? normalizePhone(phone, country ?? "IN") : null;
  return {
    provider_key: "apollo",
    provider_record_id: String(o.id ?? o.organization_id),
    name: o.name,
    domain: normalizeDomain(o.primary_domain ?? o.website_url) ?? undefined,
    website: normalizeWebsite(o.website_url ?? o.primary_domain) ?? undefined,
    industry: o.industry ?? undefined,
    description: o.short_description ?? o.seo_description ?? undefined,
    keywords: Array.isArray(o.keywords) ? o.keywords.slice(0, 30) : undefined,
    employee_count: o.estimated_num_employees ?? undefined,
    employee_range: employeeRangeFor(o.estimated_num_employees),
    founded_year: o.founded_year ?? undefined,
    country_iso2: country,
    state: o.state ?? undefined,
    city: o.city ?? undefined,
    postal_code: o.postal_code ?? undefined,
    address: o.raw_address ?? o.street_address ?? undefined,
    phone_raw: phone ?? undefined,
    phone_e164: p?.e164 ?? undefined,
    social_profiles: Object.fromEntries(
      [["linkedin", o.linkedin_url], ["twitter", o.twitter_url], ["facebook", o.facebook_url]].filter(([, v]) => !!v),
    ),
    raw: keepRaw ? o : undefined,
  };
}

export function mapApolloPerson(p: Any, keepRaw: boolean): NormalizedContact {
  const name = p.name || [p.first_name, p.last_name ?? p.last_name_obfuscated].filter(Boolean).join(" ");
  const country = countryToIso2(p.country);
  const phoneRaw = p.phone_numbers?.[0]?.sanitized_number ?? p.phone_numbers?.[0]?.raw_number;
  const ph = phoneRaw ? normalizePhone(phoneRaw, country ?? "IN") : null;
  const email = typeof p.email === "string" && !p.email.startsWith("email_not_unlocked") ? p.email.toLowerCase() : undefined;
  const emailStatus = p.email_status === "verified" ? "verified" : email ? "unverified" : undefined;
  return {
    provider_key: "apollo",
    provider_record_id: String(p.id),
    company_provider_record_id: p.organization_id ?? p.organization?.id ?? undefined,
    company_domain: normalizeDomain(p.organization?.primary_domain ?? p.organization?.website_url) ?? undefined,
    company_name: p.organization?.name ?? undefined,
    full_name: name,
    ...splitName(name),
    designation: p.title ?? undefined,
    seniority: p.seniority ?? undefined,
    department: Array.isArray(p.departments) ? p.departments[0] : undefined,
    email,
    // Apollo "verified" is Apollo's own verification; we still record our own verification separately.
    email_status: emailStatus,
    email_origin: email ? "provider" : undefined,
    phone_raw: phoneRaw ?? undefined,
    phone_e164: ph?.e164 ?? undefined,
    profile_url: p.linkedin_url ?? undefined,
    country_iso2: country,
    city: p.city ?? undefined,
    raw: keepRaw ? p : undefined,
  };
}

export const apollo: SourcingProvider = {
  key: "apollo",

  async searchCompanies(ctx, f: SearchFilters, cursor, pageSize): Promise<Page<NormalizedCompany>> {
    const page = typeof cursor === "number" ? cursor : 1;
    const body: Record<string, unknown> = { page, per_page: Math.min(100, pageSize) };
    if (f.company_name) body.q_organization_name = f.company_name;
    if (f.locations?.length) body.organization_locations = f.locations.map(locationString);
    if (f.employee_ranges?.length) body.organization_num_employees_ranges = f.employee_ranges.map((r) => RANGE_MAP[r]);
    const tags = [...(f.sub_industries ?? []), ...(f.industries ?? []).filter((i) => i !== "Other"), ...(f.keywords ?? [])];
    if (tags.length) body.q_organization_keyword_tags = tags;
    if (f.website) body.q_organization_domains_list = [normalizeDomain(f.website)].filter(Boolean);

    const data = await providerFetch<Any>(ctx, "company_search", `${base(ctx)}/mixed_companies/search`, {
      method: "POST", headers: headers(ctx), body,
      countRecords: (d: Any) => (d?.organizations?.length ?? 0) + (d?.accounts?.length ?? 0),
    });
    const keep = ctx.provider.config.allow_content_storage !== false;
    const orgs = [...(data.organizations ?? []), ...(data.accounts ?? [])];
    const totalPages = data.pagination?.total_pages ?? 0;
    return {
      records: orgs.filter((o: Any) => o?.name).map((o: Any) => mapApolloOrg(o, keep)),
      next: page < totalPages && page < 500 ? page + 1 : null,
      total_available: data.pagination?.total_entries ?? null,
    };
  },

  async searchContacts(ctx, q: ContactQuery, cursor, pageSize): Promise<Page<NormalizedContact>> {
    const page = typeof cursor === "number" ? cursor : 1;
    const body: Record<string, unknown> = { page, per_page: Math.min(100, pageSize), include_similar_titles: true };
    if (q.designations?.length) body.person_titles = q.designations;
    if (q.company?.provider_record_id) body.organization_ids = [q.company.provider_record_id];
    else if (q.company?.domain) body.q_organization_domains_list = [q.company.domain];
    if (q.locations?.length && !q.company) body.person_locations = q.locations.map(locationString);
    if (!q.designations?.length) body.person_seniorities = ["owner", "founder", "c_suite", "partner", "vp", "head", "director"];

    const data = await providerFetch<Any>(ctx, "contact_search", `${base(ctx)}/mixed_people/api_search`, {
      method: "POST", headers: headers(ctx), body, countRecords: (d: Any) => d?.people?.length ?? 0,
    });
    const keep = ctx.provider.config.allow_content_storage !== false;
    const people = data.people ?? [];
    const totalPages = data.pagination?.total_pages ?? (people.length === body.per_page ? page + 1 : page);
    return {
      records: people.map((p: Any) => mapApolloPerson(p, keep)),
      next: page < totalPages && page < 500 ? page + 1 : null,
      total_available: data.pagination?.total_entries ?? data.total_entries ?? null,
    };
  },

  async revealContact(ctx, c: NormalizedContact): Promise<NormalizedContact | null> {
    const body: Record<string, unknown> = { id: c.provider_record_id, reveal_personal_emails: false };
    const data = await providerFetch<Any>(ctx, "contact_reveal", `${base(ctx)}/people/match`, {
      method: "POST", headers: headers(ctx), body, countRecords: (d: Any) => (d?.person ? 1 : 0),
    });
    if (!data?.person) return null;
    return mapApolloPerson(data.person, ctx.provider.config.allow_content_storage !== false);
  },

  async testConnection(ctx) {
    try {
      await providerFetch(ctx, "health", `${base(ctx)}/auth/health`, { headers: headers(ctx), retries: 0 });
      return { ok: true, message: "Apollo API key accepted" };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  },
};
