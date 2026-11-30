// Google Places API (New) adapter — Text Search
// POST https://places.googleapis.com/v1/places:searchText
//
// TERMS: Google Maps Platform terms restrict caching/storing Places content (other than place IDs).
// The provider row ships with config.allow_content_storage = false. In that mode:
//   * results can be shown live in search,
//   * bulk jobs refuse to persist Places content (see pipeline.ts),
//   * when a user saves a single result, only the place_id + name/website the USER confirms are kept.
// Change that flag only after your own legal review / Google agreement.
import type { NormalizedCompany, SearchFilters } from "../lib/types.ts";
import { normalizeDomain, normalizePhone, normalizeWebsite } from "../lib/normalize.ts";
import { locationString } from "../lib/countries.ts";
import { providerFetch } from "./http.ts";
import type { Page, SourcingProvider } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const FIELD_MASK = [
  "places.id", "places.displayName", "places.formattedAddress", "places.addressComponents",
  "places.nationalPhoneNumber", "places.internationalPhoneNumber", "places.websiteUri",
  "places.primaryTypeDisplayName", "places.types", "places.businessStatus", "nextPageToken",
].join(",");

function component(p: Any, type: string): string | undefined {
  return p.addressComponents?.find((c: Any) => c.types?.includes(type))?.longText;
}

export function mapPlace(p: Any, keepRaw: boolean, fallbackCountry?: string): NormalizedCompany {
  const country = p.addressComponents?.find((c: Any) => c.types?.includes("country"))?.shortText ?? fallbackCountry;
  const phone = p.internationalPhoneNumber ?? p.nationalPhoneNumber;
  const ph = phone ? normalizePhone(phone, country ?? "IN") : null;
  return {
    provider_key: "google_places",
    provider_record_id: p.id,
    name: p.displayName?.text ?? "Unknown",
    domain: normalizeDomain(p.websiteUri) ?? undefined,
    website: normalizeWebsite(p.websiteUri) ?? undefined,
    industry: p.primaryTypeDisplayName?.text ?? undefined,
    country_iso2: country,
    state: component(p, "administrative_area_level_1"),
    district: component(p, "administrative_area_level_3") ?? component(p, "administrative_area_level_2"),
    city: component(p, "locality") ?? component(p, "administrative_area_level_2"),
    locality: component(p, "sublocality_level_1") ?? component(p, "sublocality"),
    postal_code: component(p, "postal_code"),
    address: p.formattedAddress ?? undefined,
    phone_raw: phone ?? undefined,
    phone_e164: ph?.e164 ?? undefined,
    raw: keepRaw ? p : undefined,
  };
}

function buildQueries(f: SearchFilters): { text: string; region?: string }[] {
  const what = f.sub_industries?.[0] ?? f.keywords?.join(" ") ?? f.industries?.[0] ?? f.company_name ?? "businesses";
  const locs = f.locations?.length ? f.locations : [undefined];
  return locs.map((l) => ({
    text: l ? `${what} in ${locationString(l)}` : what,
    region: l?.country_iso2?.toLowerCase(),
  }));
}

export const googlePlaces: SourcingProvider = {
  key: "google_places",

  // cursor = { q: index into location queries, token: nextPageToken }
  async searchCompanies(ctx, f, cursor, pageSize): Promise<Page<NormalizedCompany>> {
    const queries = buildQueries(f);
    const c = (cursor as { q: number; token?: string } | null) ?? { q: 0 };
    const query = queries[c.q];
    if (!query) return { records: [], next: null };
    const body: Record<string, unknown> = { textQuery: query.text, pageSize: Math.min(20, pageSize), languageCode: "en" };
    if (query.region) body.regionCode = query.region;
    if (c.token) body.pageToken = c.token;

    const data = await providerFetch<Any>(ctx, "company_search", `${ctx.provider.base_url ?? "https://places.googleapis.com/v1"}/places:searchText`, {
      method: "POST",
      headers: { "X-Goog-Api-Key": ctx.apiKey, "X-Goog-FieldMask": FIELD_MASK },
      body, countRecords: (d: Any) => d?.places?.length ?? 0,
    });
    const keep = ctx.provider.config.allow_content_storage === true;
    const records = (data.places ?? [])
      .filter((p: Any) => p.businessStatus !== "CLOSED_PERMANENTLY")
      .map((p: Any) => mapPlace(p, keep, query.region?.toUpperCase()));
    const next = data.nextPageToken ? { q: c.q, token: data.nextPageToken } : c.q + 1 < queries.length ? { q: c.q + 1 } : null;
    return { records, next, total_available: null };
  },

  async testConnection(ctx) {
    try {
      await providerFetch(ctx, "health", `${ctx.provider.base_url ?? "https://places.googleapis.com/v1"}/places:searchText`, {
        method: "POST", retries: 0,
        headers: { "X-Goog-Api-Key": ctx.apiKey, "X-Goog-FieldMask": "places.id" },
        body: { textQuery: "office in Mumbai", pageSize: 1 },
      });
      return { ok: true, message: "Google Places API key accepted" };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  },
};
