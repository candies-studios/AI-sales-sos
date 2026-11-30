// Pure normalisation helpers. No runtime-specific imports so they run in Deno and Vitest.
import type { EmployeeRange, VerificationStatus } from "./types.ts";

const LEGAL_SUFFIX =
  /\b(private|pvt|limited|ltd|llp|llc|inc|incorporated|corp|corporation|co|company|plc|gmbh|fze|fzco|fz llc|sa|sas|pte|pty|the)\b\.?/g;

/** Mirrors SQL ls_normalize_company_name so client/server dedupe keys agree. */
export function normalizeCompanyName(name: string | null | undefined): string | null {
  if (!name) return null;
  const s = name.toLowerCase().replace(LEGAL_SUFFIX, " ").replace(/[^a-z0-9]+/g, " ").trim();
  return s.length ? s : null;
}

/** Mirrors SQL ls_normalize_domain. Accepts URLs, bare domains or emails. */
export function normalizeDomain(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = input.trim().toLowerCase();
  if (s.includes("@") && !s.includes("/")) s = s.split("@").pop()!;
  s = s.replace(/^(https?:\/\/)?(www\.)?/, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(s)) return null;
  return s;
}

export function normalizeWebsite(input: string | null | undefined): string | null {
  const d = normalizeDomain(input);
  return d ? `https://${d}` : null;
}

export function normalizeEmail(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

export function splitName(full: string): { first_name?: string; last_name?: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { first_name: parts[0] };
  return { first_name: parts[0], last_name: parts.slice(1).join(" ") };
}

export function employeeRangeFor(count: number | null | undefined): EmployeeRange | undefined {
  if (count == null || !Number.isFinite(count) || count < 1) return undefined;
  if (count <= 10) return "1-10";
  if (count <= 50) return "11-50";
  if (count <= 200) return "51-200";
  if (count <= 500) return "201-500";
  if (count <= 1000) return "501-1000";
  if (count <= 5000) return "1001-5000";
  return "5001+";
}

// ---------------------------------------------------------------------------
// Phones
// ---------------------------------------------------------------------------
export const COUNTRY_DIAL: Record<string, string> = {
  IN: "91", AE: "971", US: "1", CA: "1", GB: "44", AU: "61", SG: "65", SA: "966", DE: "49", FR: "33",
  QA: "974", OM: "968", KW: "965", BH: "973", NZ: "64", IE: "353", NL: "31", ES: "34", IT: "39",
  CH: "41", SE: "46", MY: "60", ID: "62", TH: "66", PH: "63", JP: "81", HK: "852", ZA: "27",
  NG: "234", KE: "254", BD: "880", LK: "94", NP: "977", EG: "20",
};

export type LineType = "mobile" | "landline" | "toll_free" | "unknown";

export interface PhoneResult {
  e164: string | null;
  country_iso2: string | null;
  line_type: LineType;
  /** Only ever 'valid_format' or 'invalid' — a format check is not proof a number is active. */
  status: Extract<VerificationStatus, "valid_format" | "invalid">;
  reason?: string;
}

/** National significant number rules per country (format only). */
function checkNational(iso: string, nsn: string): { ok: boolean; line: LineType; reason?: string } {
  switch (iso) {
    case "IN":
      if (/^[6-9]\d{9}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^1800\d{6,7}$/.test(nsn)) return { ok: true, line: "toll_free" };
      // Landline: STD code (2–4 digits, not starting 0) + subscriber, total 10 digits
      if (/^[1-5]\d{9}$/.test(nsn)) return { ok: true, line: "landline" };
      return { ok: false, line: "unknown", reason: "Indian numbers have 10 digits (mobiles start 6–9)" };
    case "AE":
      if (/^5[024568]\d{7}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^800\d{2,9}$/.test(nsn)) return { ok: true, line: "toll_free" };
      if (/^[2-79]\d{7}$/.test(nsn)) return { ok: true, line: "landline" };
      return { ok: false, line: "unknown", reason: "UAE numbers: 9-digit mobiles (5x) or 8-digit landlines" };
    case "US":
    case "CA":
      if (/^8(00|33|44|55|66|77|88)\d{7}$/.test(nsn)) return { ok: true, line: "toll_free" };
      if (/^[2-9]\d{2}[2-9]\d{6}$/.test(nsn)) return { ok: true, line: "unknown" };
      return { ok: false, line: "unknown", reason: "NANP numbers have 10 digits" };
    case "GB":
      if (/^7\d{9}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^80\d{7,8}$/.test(nsn)) return { ok: true, line: "toll_free" };
      if (/^[123]\d{8,9}$/.test(nsn)) return { ok: true, line: "landline" };
      return { ok: false, line: "unknown", reason: "UK numbers have 9–10 digits after the leading 0" };
    case "AU":
      if (/^4\d{8}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^[2378]\d{8}$/.test(nsn)) return { ok: true, line: "landline" };
      if (/^1(800|300)\d{6}$/.test(nsn)) return { ok: true, line: "toll_free" };
      return { ok: false, line: "unknown", reason: "Australian numbers have 9 digits after the leading 0" };
    case "SG":
      if (/^[89]\d{7}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^6\d{7}$/.test(nsn)) return { ok: true, line: "landline" };
      if (/^1800\d{7}$/.test(nsn)) return { ok: true, line: "toll_free" };
      return { ok: false, line: "unknown", reason: "Singapore numbers have 8 digits" };
    case "SA":
      if (/^5\d{8}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^1\d{7}$/.test(nsn)) return { ok: true, line: "landline" };
      if (/^800\d{7}$/.test(nsn)) return { ok: true, line: "toll_free" };
      return { ok: false, line: "unknown", reason: "Saudi mobiles have 9 digits starting with 5" };
    case "FR":
      if (/^[67]\d{8}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^[1-59]\d{8}$/.test(nsn)) return { ok: true, line: "landline" };
      if (/^80\d{7}$/.test(nsn)) return { ok: true, line: "toll_free" };
      return { ok: false, line: "unknown", reason: "French numbers have 9 digits after the leading 0" };
    case "DE":
      if (/^1[5-7]\d{8,9}$/.test(nsn)) return { ok: true, line: "mobile" };
      if (/^[2-9]\d{5,11}$/.test(nsn)) return { ok: true, line: "landline" };
      return { ok: false, line: "unknown", reason: "German number length out of range" };
    default:
      if (/^\d{6,14}$/.test(nsn)) return { ok: true, line: "unknown" };
      return { ok: false, line: "unknown", reason: "Number length out of range" };
  }
}

function isoForDial(digits: string): string | null {
  // Longest-prefix match on dial codes (NANP resolved to US unless told otherwise)
  const entries = Object.entries(COUNTRY_DIAL).sort((a, b) => b[1].length - a[1].length);
  for (const [iso, dial] of entries) {
    if (digits.startsWith(dial) && !(iso === "CA")) return iso;
  }
  return null;
}

/**
 * Normalise a phone number to E.164.
 * Handles Indian conventions: leading 0 trunk prefix, "+91-", "091", "0091", spaces, and 11-digit "0XXXXXXXXXX".
 */
export function normalizePhone(raw: string | null | undefined, defaultCountry = "IN"): PhoneResult {
  const fail = (reason: string): PhoneResult => ({ e164: null, country_iso2: null, line_type: "unknown", status: "invalid", reason });
  if (!raw) return fail("empty");
  const cleaned = raw.replace(/(ext\.?|x|extn\.?)\s*\d+$/i, "").trim();
  let digits = cleaned.replace(/[^\d+]/g, "");
  if (!digits) return fail("no digits");

  let iso: string | null = null;
  let nsn: string;

  if (digits.startsWith("+") || digits.startsWith("00")) {
    digits = digits.replace(/^\+|^00/, "");
    iso = isoForDial(digits);
    if (!iso) return fail("unknown country code");
    if (iso === "US" && defaultCountry === "CA") iso = "CA";
    nsn = digits.slice(COUNTRY_DIAL[iso].length);
  } else {
    iso = defaultCountry.toUpperCase();
    const dial = COUNTRY_DIAL[iso];
    if (!dial) return fail("unsupported default country");
    digits = digits.replace(/\+/g, "");
    if (iso === "IN" && /^0?91[6-9]\d{9}$/.test(digits)) digits = digits.replace(/^0?91/, "");
    else if (digits.length > 10 && digits.startsWith(dial) && iso !== "US" && iso !== "CA") digits = digits.slice(dial.length);
    else if ((iso === "US" || iso === "CA") && digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
    nsn = digits;
  }
  // strip national trunk prefix 0 (IN, GB, AU, FR, DE, AE, SA, ...)
  if (!["US", "CA", "SG", "IT"].includes(iso)) nsn = nsn.replace(/^0+/, "");

  const check = checkNational(iso, nsn);
  if (!check.ok) return { e164: null, country_iso2: iso, line_type: "unknown", status: "invalid", reason: check.reason };
  return { e164: `+${COUNTRY_DIAL[iso]}${nsn}`, country_iso2: iso, line_type: check.line, status: "valid_format" };
}

export function formatPhoneDisplay(e164: string | null | undefined): string {
  if (!e164) return "";
  if (e164.startsWith("+91") && e164.length === 13) return `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;
  if (e164.startsWith("+971")) return `+971 ${e164.slice(4, 6)} ${e164.slice(6, 9)} ${e164.slice(9)}`;
  if (e164.startsWith("+1") && e164.length === 12) return `+1 (${e164.slice(2, 5)}) ${e164.slice(5, 8)}-${e164.slice(8)}`;
  return e164;
}
