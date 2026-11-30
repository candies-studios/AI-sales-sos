// Indian registration identifiers — FORMAT validation only.
// A passing format check does not mean the registration exists or belongs to the company.
// Values are only ever stored when they came from an authorised source or the user.

const GSTIN_RE = /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GST_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** GSTIN: 15 chars, state code + PAN + entity + 'Z' + check digit (mod-36 checksum). */
export function validateGstin(input: string): { valid: boolean; reason?: string; state_code?: string } {
  const g = input.trim().toUpperCase();
  if (!GSTIN_RE.test(g)) return { valid: false, reason: "GSTIN must be 15 characters in the standard format" };
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GST_CHARS.indexOf(g[i]);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  const check = GST_CHARS[(36 - (sum % 36)) % 36];
  if (check !== g[14]) return { valid: false, reason: "GSTIN checksum does not match" };
  return { valid: true, state_code: g.slice(0, 2) };
}

/** CIN: 21 chars, e.g. U72200MH2009PTC123456 */
export function validateCin(input: string): { valid: boolean; reason?: string } {
  const c = input.trim().toUpperCase();
  return /^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/.test(c)
    ? { valid: true } : { valid: false, reason: "CIN must be 21 characters, e.g. U72200MH2009PTC123456" };
}

/** Udyam registration number: UDYAM-XX-00-0000000 */
export function validateUdyam(input: string): { valid: boolean; reason?: string } {
  const u = input.trim().toUpperCase();
  return /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(u)
    ? { valid: true } : { valid: false, reason: "Udyam number format is UDYAM-XX-00-0000000" };
}
