// Transparent, deterministic lead scoring. Every point awarded carries a human-readable reason.
// AI is NOT used to compute the score: users and admins must be able to audit it.
import {
  DEFAULT_WEIGHTS, type IcpDefinition, type ScoreCategory, type ScoringWeights, type VerificationStatus,
} from "./types.ts";

export interface ScoreInputCompany {
  name: string;
  industry?: string | null;
  sub_industry?: string | null;
  description?: string | null;
  keywords?: string[] | null;
  employee_range?: string | null;
  market_type?: string | null;
  country_iso2?: string | null;
  state?: string | null;
  city?: string | null;
  website?: string | null;
  phone_e164?: string | null;
  public_email?: string | null;
  email_status?: VerificationStatus | null;
  phone_status?: VerificationStatus | null;
  address?: string | null;
  source_count?: number;
}

export interface ScoreInputContact {
  designation?: string | null;
  seniority?: string | null;
  email?: string | null;
  email_status?: VerificationStatus | null;
  phone_e164?: string | null;
  phone_status?: VerificationStatus | null;
  profile_url?: string | null;
}

export interface CriterionResult {
  key: keyof ScoringWeights;
  label: string;
  points: number;
  max: number;
  reasons: string[];
}

export interface ScoreResult {
  total: number;
  category: ScoreCategory;
  icp_fit: number;
  contact_completeness: number;
  data_confidence: number;
  buying_intent: number | null;
  breakdown: CriterionResult[];
  weights: ScoringWeights;
  disclaimer: string;
}

const lc = (s?: string | null) => (s ?? "").toLowerCase().trim();
const anyIncludes = (hay: string, needles: string[]) => needles.some((n) => n && hay.includes(lc(n)));

export function categoryFor(total: number): ScoreCategory {
  if (total >= 80) return "high_fit";
  if (total >= 60) return "good_fit";
  if (total >= 40) return "moderate_fit";
  return "low_fit";
}

export const CATEGORY_LABEL: Record<ScoreCategory, string> = {
  high_fit: "High Fit", good_fit: "Good Fit", moderate_fit: "Moderate Fit", low_fit: "Low Fit",
};

const SENIOR_TITLES = ["founder", "co-founder", "cofounder", "owner", "proprietor", "partner", "ceo", "chief", "managing director", "md", "president"];
const HEAD_TITLES = ["director", "head", "vp", "vice president", "gm", "general manager"];

export function normalizeWeights(w?: Partial<ScoringWeights> | null): ScoringWeights {
  const merged = { ...DEFAULT_WEIGHTS, ...(w ?? {}) } as ScoringWeights;
  const sum = Object.values(merged).reduce((a, b) => a + (Number(b) || 0), 0);
  if (sum <= 0) return { ...DEFAULT_WEIGHTS };
  // Rescale so the total is always out of 100
  const out = {} as ScoringWeights;
  for (const k of Object.keys(merged) as (keyof ScoringWeights)[]) out[k] = Math.round(((Number(merged[k]) || 0) / sum) * 1000) / 10;
  return out;
}

export function scoreProspect(
  company: ScoreInputCompany,
  contact: ScoreInputContact | null,
  icp: IcpDefinition,
  weightsIn?: Partial<ScoringWeights> | null,
): ScoreResult {
  const w = normalizeWeights(weightsIn);
  const breakdown: CriterionResult[] = [];

  // 1. Industry relevance
  {
    const reasons: string[] = [];
    let frac = 0;
    const targets = [...(icp.industries ?? []), ...(icp.sub_industries ?? [])];
    const ind = `${lc(company.industry)} ${lc(company.sub_industry)}`;
    const text = `${ind} ${lc(company.description)} ${(company.keywords ?? []).join(" ").toLowerCase()}`;
    if (!targets.length) { frac = 0.5; reasons.push("No target industry defined in ICP — neutral half credit"); }
    else if (anyIncludes(ind, icp.sub_industries ?? []) && (icp.sub_industries?.length ?? 0) > 0) { frac = 1; reasons.push(`Sub-industry matches (${company.sub_industry})`); }
    else if (anyIncludes(ind, icp.industries ?? [])) { frac = icp.sub_industries?.length ? 0.8 : 1; reasons.push(`Industry matches (${company.industry})`); }
    else if (anyIncludes(text, targets)) { frac = 0.5; reasons.push("Target industry mentioned in description/keywords only"); }
    else if (!company.industry) { frac = 0.2; reasons.push("Industry unknown"); }
    else reasons.push(`Industry "${company.industry}" is outside the target list`);
    breakdown.push({ key: "industry", label: "Industry relevance", points: frac * w.industry, max: w.industry, reasons });
  }

  // 2. Geography
  {
    const reasons: string[] = [];
    let frac = 0;
    const hasGeo = (icp.countries?.length ?? 0) + (icp.states?.length ?? 0) + (icp.cities?.length ?? 0) > 0;
    if (!hasGeo) { frac = 0.5; reasons.push("No target geography defined — neutral half credit"); }
    else if (icp.cities?.length && anyIncludes(lc(company.city), icp.cities) && company.city) { frac = 1; reasons.push(`City matches (${company.city})`); }
    else if (icp.states?.length && company.state && anyIncludes(lc(company.state), icp.states)) { frac = 0.8; reasons.push(`State matches (${company.state})`); }
    else if (icp.countries?.length && company.country_iso2 && icp.countries.map((c) => c.toUpperCase()).includes(company.country_iso2.toUpperCase())) {
      frac = icp.cities?.length || icp.states?.length ? 0.5 : 1;
      reasons.push(`Country matches (${company.country_iso2})`);
    } else if (!company.country_iso2) { frac = 0.1; reasons.push("Location unknown"); }
    else reasons.push("Location outside target geography");
    breakdown.push({ key: "geography", label: "Geographic relevance", points: frac * w.geography, max: w.geography, reasons });
  }

  // 3. Company profile (size, model, keywords)
  {
    const reasons: string[] = [];
    let parts = 0, got = 0;
    if (icp.employee_ranges?.length) {
      parts++;
      if (company.employee_range && icp.employee_ranges.includes(company.employee_range)) { got++; reasons.push(`Company size ${company.employee_range} is in target range`); }
      else if (!company.employee_range) { got += 0.3; reasons.push("Company size unknown"); }
      else reasons.push(`Company size ${company.employee_range} outside target`);
    }
    if (icp.market_type) {
      parts++;
      if (lc(company.market_type) === lc(icp.market_type)) { got++; reasons.push(`Business model is ${icp.market_type.toUpperCase()}`); }
      else if (!company.market_type) { got += 0.3; reasons.push("B2B/B2C model unknown"); }
      else reasons.push(`Business model ${company.market_type} differs from target`);
    }
    if (icp.keywords?.length) {
      parts++;
      const text = `${lc(company.description)} ${(company.keywords ?? []).join(" ").toLowerCase()} ${lc(company.name)}`;
      const hits = icp.keywords.filter((k) => text.includes(lc(k)));
      got += Math.min(1, hits.length / Math.min(3, icp.keywords.length));
      reasons.push(hits.length ? `Keyword matches: ${hits.join(", ")}` : "No ICP keywords found in company profile");
    }
    let frac: number;
    if (!parts) { frac = company.description ? 0.6 : 0.4; reasons.push("No profile criteria in ICP — credit based on profile completeness"); }
    else frac = got / parts;
    breakdown.push({ key: "company_profile", label: "Company profile relevance", points: frac * w.company_profile, max: w.company_profile, reasons });
  }

  // 4. Decision-maker relevance
  {
    const reasons: string[] = [];
    let frac = 0;
    const title = lc(contact?.designation);
    if (!contact) { frac = 0; reasons.push("No decision-maker identified yet"); }
    else if (icp.designations?.length && anyIncludes(title, icp.designations)) { frac = 1; reasons.push(`Designation matches target (${contact.designation})`); }
    else if (anyIncludes(title, SENIOR_TITLES)) { frac = icp.designations?.length ? 0.75 : 1; reasons.push(`Senior decision-maker (${contact.designation})`); }
    else if (anyIncludes(title, HEAD_TITLES)) { frac = 0.6; reasons.push(`Department head/director (${contact.designation})`); }
    else if (title) { frac = 0.3; reasons.push(`Contact identified but not a target designation (${contact.designation})`); }
    else { frac = 0.2; reasons.push("Contact identified without designation"); }
    breakdown.push({ key: "decision_maker", label: "Decision-maker relevance", points: frac * w.decision_maker, max: w.decision_maker, reasons });
  }

  // 5. Contact completeness
  const completenessChecks: [string, boolean][] = [
    ["Website", !!company.website],
    ["Business phone", !!(contact?.phone_e164 || company.phone_e164)],
    ["Business email", !!(contact?.email || company.public_email)],
    ["Decision-maker", !!contact],
    ["Address", !!(company.address || company.city)],
  ];
  const completeFrac = completenessChecks.filter(([, v]) => v).length / completenessChecks.length;
  breakdown.push({
    key: "contact_completeness", label: "Contact information completeness",
    points: completeFrac * w.contact_completeness, max: w.contact_completeness,
    reasons: completenessChecks.map(([k, v]) => `${k}: ${v ? "available" : "missing"}`),
  });

  // 6. Verification status
  {
    const reasons: string[] = [];
    const es = contact?.email ? contact.email_status : company.public_email ? company.email_status : null;
    const ps = contact?.phone_e164 ? contact.phone_status : company.phone_e164 ? company.phone_status : null;
    const val = (s?: VerificationStatus | null) => s === "verified" ? 1 : s === "valid_format" ? 0.4 : s === "invalid" ? 0 : s ? 0.1 : 0;
    const frac = (val(es) * 0.6 + val(ps) * 0.4);
    reasons.push(`Email: ${es ?? "none"}`, `Phone: ${ps ?? "none"}`);
    if (es === "valid_format" || ps === "valid_format") reasons.push("Format-valid is not proof the address/number is active");
    breakdown.push({ key: "verification", label: "Verification status", points: frac * w.verification, max: w.verification, reasons });
  }

  for (const b of breakdown) b.points = Math.round(b.points * 10) / 10;
  const total = Math.max(0, Math.min(100, Math.round(breakdown.reduce((a, b) => a + b.points, 0))));

  const pick = (k: keyof ScoringWeights) => breakdown.find((b) => b.key === k)!;
  const icpParts = ["industry", "geography", "company_profile", "decision_maker"] as const;
  const icpMax = icpParts.reduce((a, k) => a + pick(k).max, 0);
  const icpGot = icpParts.reduce((a, k) => a + pick(k).points, 0);

  // Data confidence: verification + multi-source corroboration
  const sources = company.source_count ?? 1;
  const ver = pick("verification");
  const dataConfidence = Math.round(Math.min(100, (ver.max ? (ver.points / ver.max) * 60 : 0) + Math.min(40, sources * 20)));

  return {
    total,
    category: categoryFor(total),
    icp_fit: icpMax ? Math.round((icpGot / icpMax) * 100) : 0,
    contact_completeness: Math.round(completeFrac * 100),
    data_confidence: dataConfidence,
    buying_intent: null, // only set when evidence-backed intent signals are integrated
    breakdown,
    weights: w,
    disclaimer: "Score reflects profile fit against your ICP. It is not evidence of purchase intent.",
  };
}

/** Build an ICP from search filters when the org has no scoring profile yet. */
export function icpFromFilters(f: {
  industries?: string[]; sub_industries?: string[]; locations?: { country_iso2: string; state?: string; city?: string }[];
  employee_ranges?: string[]; designations?: string[]; keywords?: string[]; market_type?: string;
}): IcpDefinition {
  const locs = f.locations ?? [];
  return {
    industries: f.industries, sub_industries: f.sub_industries,
    countries: [...new Set(locs.map((l) => l.country_iso2))],
    states: locs.map((l) => l.state).filter(Boolean) as string[],
    cities: locs.map((l) => l.city).filter(Boolean) as string[],
    employee_ranges: f.employee_ranges, designations: f.designations, keywords: f.keywords, market_type: f.market_type,
  };
}
