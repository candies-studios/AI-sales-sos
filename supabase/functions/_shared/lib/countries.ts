export const COUNTRY_NAMES: Record<string, string> = {
  IN: "India", AE: "United Arab Emirates", US: "United States", GB: "United Kingdom", CA: "Canada",
  AU: "Australia", SG: "Singapore", SA: "Saudi Arabia", DE: "Germany", FR: "France", QA: "Qatar",
  OM: "Oman", KW: "Kuwait", BH: "Bahrain", NZ: "New Zealand", IE: "Ireland", NL: "Netherlands",
  ES: "Spain", IT: "Italy", CH: "Switzerland", SE: "Sweden", MY: "Malaysia", ID: "Indonesia",
  TH: "Thailand", PH: "Philippines", JP: "Japan", HK: "Hong Kong", ZA: "South Africa", NG: "Nigeria",
  KE: "Kenya", BD: "Bangladesh", LK: "Sri Lanka", NP: "Nepal", EG: "Egypt",
};

const ALIASES: Record<string, string> = {
  "uae": "AE", "u.a.e.": "AE", "usa": "US", "u.s.a.": "US", "united states of america": "US",
  "uk": "GB", "england": "GB", "great britain": "GB", "ksa": "SA", "kingdom of saudi arabia": "SA", "bharat": "IN",
};

export function countryToIso2(name: string | null | undefined): string | undefined {
  if (!name) return undefined;
  const n = name.trim().toLowerCase();
  if (/^[a-z]{2}$/.test(n)) return n.toUpperCase();
  if (ALIASES[n]) return ALIASES[n];
  for (const [iso, cname] of Object.entries(COUNTRY_NAMES)) if (cname.toLowerCase() === n) return iso;
  return undefined;
}

/** "Navi Mumbai, Maharashtra, India" style string used by Apollo/Google text queries. */
export function locationString(l: { country_iso2: string; state?: string; city?: string; locality?: string; postal_code?: string }): string {
  return [l.locality, l.city, l.state, l.postal_code, COUNTRY_NAMES[l.country_iso2] ?? l.country_iso2].filter(Boolean).join(", ");
}
