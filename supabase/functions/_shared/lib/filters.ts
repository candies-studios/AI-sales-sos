// Server-side validation of search filters (never trust the browser).
import { EMPLOYEE_RANGES, type SearchFilters } from "./types.ts";

const MAX_STR = 200;
const MAX_LIST = 50;

const str = (v: unknown, field: string, errors: string[]): string | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") { errors.push(`${field} must be a string`); return undefined; }
  const s = v.trim();
  if (s.length > MAX_STR) { errors.push(`${field} is too long`); return undefined; }
  return s || undefined;
};

const list = (v: unknown, field: string, errors: string[]): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) { errors.push(`${field} must be an array`); return undefined; }
  if (v.length > MAX_LIST) { errors.push(`${field} has too many values (max ${MAX_LIST})`); return undefined; }
  const out = v.map((x) => (typeof x === "string" ? x.trim() : "")).filter((x) => x && x.length <= MAX_STR);
  return out.length ? [...new Set(out)] : undefined;
};

const bool = (v: unknown) => (v === true ? true : undefined);

export function validateFilters(input: unknown): { ok: true; filters: SearchFilters } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== "object") return { ok: false, errors: ["filters must be an object"] };
  const f = input as Record<string, unknown>;

  const locations: SearchFilters["locations"] = [];
  if (f.locations !== undefined) {
    if (!Array.isArray(f.locations) || f.locations.length > MAX_LIST) errors.push("locations must be an array (max 50)");
    else for (const [i, l] of (f.locations as Record<string, unknown>[]).entries()) {
      const iso = typeof l?.country_iso2 === "string" ? l.country_iso2.toUpperCase() : "";
      if (!/^[A-Z]{2}$/.test(iso)) { errors.push(`locations[${i}].country_iso2 must be an ISO-2 code`); continue; }
      const pin = str(l.postal_code, `locations[${i}].postal_code`, errors);
      if (iso === "IN" && pin && !/^[1-9]\d{5}$/.test(pin)) errors.push(`locations[${i}].postal_code must be a 6-digit Indian PIN code`);
      locations.push({
        country_iso2: iso,
        state: str(l.state, "state", errors), city: str(l.city, "city", errors),
        district: str(l.district, "district", errors), postal_code: pin, locality: str(l.locality, "locality", errors),
      });
    }
  }

  const ranges = list(f.employee_ranges, "employee_ranges", errors) as SearchFilters["employee_ranges"];
  if (ranges?.some((r) => !(EMPLOYEE_RANGES as readonly string[]).includes(r))) errors.push("employee_ranges contains an unknown range");

  const market = str(f.market_type, "market_type", errors);
  if (market && !["b2b", "b2c", "b2b2c"].includes(market)) errors.push("market_type must be b2b, b2c or b2b2c");

  const filters: SearchFilters = {
    company_name: str(f.company_name, "company_name", errors),
    industries: list(f.industries, "industries", errors),
    sub_industries: list(f.sub_industries, "sub_industries", errors),
    website: str(f.website, "website", errors),
    keywords: list(f.keywords, "keywords", errors),
    description_contains: str(f.description_contains, "description_contains", errors),
    business_model: str(f.business_model, "business_model", errors),
    market_type: market as SearchFilters["market_type"],
    employee_ranges: ranges,
    locations: locations.length ? locations : undefined,
    designations: list(f.designations, "designations", errors),
    require_email: bool(f.require_email),
    require_phone: bool(f.require_phone),
    require_website: bool(f.require_website),
    require_decision_maker: bool(f.require_decision_maker),
    require_email_verified: bool(f.require_email_verified),
    require_phone_verified: bool(f.require_phone_verified),
    target_service: str(f.target_service, "target_service", errors),
  };

  const meaningful = filters.company_name || filters.industries || filters.sub_industries || filters.website ||
    filters.keywords || filters.locations || filters.designations || filters.description_contains;
  if (!meaningful) errors.push("Add at least one company, industry, keyword, location or designation filter");

  return errors.length ? { ok: false, errors } : { ok: true, filters };
}

/** Human-readable one-liner used for search history and job names. */
export function describeFilters(f: SearchFilters): string {
  const parts: string[] = [];
  if (f.sub_industries?.length) parts.push(f.sub_industries.join(", "));
  else if (f.industries?.length) parts.push(f.industries.join(", "));
  if (f.keywords?.length) parts.push(`"${f.keywords.join(", ")}"`);
  if (f.company_name) parts.push(f.company_name);
  if (f.designations?.length) parts.push(`(${f.designations.join(", ")})`);
  if (f.locations?.length) parts.push("in " + f.locations.map((l) => [l.locality, l.city, l.state, l.country_iso2].filter(Boolean).join(", ")).join(" / "));
  if (f.employee_ranges?.length) parts.push(`${f.employee_ranges.join(", ")} employees`);
  return parts.join(" ") || "Custom search";
}
