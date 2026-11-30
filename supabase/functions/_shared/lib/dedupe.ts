// Duplicate detection keys and matching. Pure — DB lookups live in _shared/pipeline.ts.
import { normalizeCompanyName, normalizeDomain, normalizeEmail } from "./normalize.ts";

export type DedupeStrategy = "skip" | "update" | "merge" | "keep_separate";

export interface CompanyKeys {
  domain: string | null;
  normalized_name: string | null;
  phone_e164: string | null;
  email: string | null;
  provider: { key: string; id: string } | null;
  gstin: string | null;
  cin: string | null;
}

export function companyKeys(c: {
  domain?: string | null; website?: string | null; name?: string | null; phone_e164?: string | null;
  public_email?: string | null; provider_key?: string; provider_record_id?: string;
  registration?: Record<string, { value: string } | undefined> | null; city?: string | null;
}): CompanyKeys {
  return {
    domain: normalizeDomain(c.domain ?? c.website ?? null),
    normalized_name: normalizeCompanyName(c.name ?? null),
    phone_e164: c.phone_e164 ?? null,
    email: normalizeEmail(c.public_email ?? null),
    provider: c.provider_key && c.provider_record_id ? { key: c.provider_key, id: c.provider_record_id } : null,
    gstin: c.registration?.gstin?.value?.toUpperCase() ?? null,
    cin: c.registration?.cin?.value?.toUpperCase() ?? null,
  };
}

export interface MatchCandidate {
  id: string;
  domain?: string | null;
  normalized_name?: string | null;
  phone_e164?: string | null;
  public_email?: string | null;
  city?: string | null;
  registration?: Record<string, { value: string } | undefined> | null;
  provider_ids?: { key: string; id: string }[];
}

export interface MatchResult {
  id: string;
  confidence: "exact" | "strong" | "possible";
  matched_on: string[];
}

/**
 * Rank candidates. Exact = provider ID / registration ID / domain. Strong = phone or email.
 * Possible = same normalized name (+ same city raises it to strong). Name alone never auto-merges.
 */
export function matchCompany(keys: CompanyKeys, candidates: MatchCandidate[], city?: string | null): MatchResult | null {
  let best: MatchResult | null = null;
  const rank = { exact: 3, strong: 2, possible: 1 } as const;
  for (const c of candidates) {
    const on: string[] = [];
    let conf: MatchResult["confidence"] | null = null;
    if (keys.provider && c.provider_ids?.some((p) => p.key === keys.provider!.key && p.id === keys.provider!.id)) { on.push("provider_record_id"); conf = "exact"; }
    if (keys.gstin && c.registration?.gstin?.value?.toUpperCase() === keys.gstin) { on.push("gstin"); conf = "exact"; }
    if (keys.cin && c.registration?.cin?.value?.toUpperCase() === keys.cin) { on.push("cin"); conf = "exact"; }
    if (keys.domain && c.domain === keys.domain) { on.push("domain"); conf = "exact"; }
    if (keys.phone_e164 && c.phone_e164 === keys.phone_e164) { on.push("phone"); conf = conf ?? "strong"; }
    if (keys.email && c.public_email?.toLowerCase() === keys.email) { on.push("email"); conf = conf ?? "strong"; }
    if (keys.normalized_name && c.normalized_name === keys.normalized_name) {
      on.push("normalized_name");
      const sameCity = !!city && !!c.city && city.toLowerCase() === c.city.toLowerCase();
      if (sameCity) on.push("city");
      conf = conf ?? (sameCity ? "strong" : "possible");
    }
    if (conf && (!best || rank[conf] > rank[best.confidence])) best = { id: c.id, confidence: conf, matched_on: on };
  }
  return best;
}

/**
 * Merge incoming fields into an existing record without destroying data:
 * only fills empty fields, unless `overwrite` explicitly lists a field.
 * Returns the patch and the list of changed fields for change history.
 */
export function safeMergePatch<T extends Record<string, unknown>>(
  existing: T, incoming: Partial<T>, overwrite: (keyof T)[] = [],
): { patch: Partial<T>; changed: (keyof T)[] } {
  const patch: Partial<T> = {};
  const changed: (keyof T)[] = [];
  for (const [k, v] of Object.entries(incoming) as [keyof T, unknown][]) {
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    const cur = existing[k];
    const empty = cur === undefined || cur === null || cur === "" || (Array.isArray(cur) && cur.length === 0);
    if (empty || overwrite.includes(k)) {
      if (JSON.stringify(cur) !== JSON.stringify(v)) { patch[k] = v as T[keyof T]; changed.push(k); }
    }
  }
  return { patch, changed };
}
