// Pure email checks. Network checks (MX, provider) live in _shared/verification.ts.
import type { VerificationStatus } from "./types.ts";

// RFC-5322-lite: practical, rejects obvious junk without being pedantic.
const EMAIL_RE =
  /^(?!.*\.\.)[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com",
  "trashmail.com", "getnada.com", "dispostable.com", "sharklasers.com", "maildrop.cc", "throwawaymail.com",
  "fakeinbox.com", "mintemail.com", "mohmal.com", "emailondeck.com", "tempinbox.com", "spamgourmet.com",
]);

export const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "yahoo.com", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com", "rediffmail.com",
  "icloud.com", "aol.com", "protonmail.com", "proton.me", "zoho.com", "gmx.com", "mail.com", "ymail.com",
]);

const ROLE_LOCALPARTS = new Set([
  "info", "sales", "contact", "support", "admin", "hello", "enquiry", "enquiries", "inquiry", "office",
  "marketing", "hr", "careers", "jobs", "accounts", "billing", "team", "help", "service", "noreply", "no-reply",
]);

export interface EmailSyntaxResult {
  email: string;
  syntax_ok: boolean;
  domain: string | null;
  disposable: boolean;
  free_mail: boolean;
  role_based: boolean;
}

export function checkEmailSyntax(input: string): EmailSyntaxResult {
  const email = input.trim().toLowerCase();
  const ok = EMAIL_RE.test(email);
  const domain = ok ? email.split("@")[1] : null;
  const local = ok ? email.split("@")[0] : "";
  return {
    email,
    syntax_ok: ok,
    domain,
    disposable: !!domain && DISPOSABLE_DOMAINS.has(domain),
    free_mail: !!domain && FREE_MAIL_DOMAINS.has(domain),
    role_based: ROLE_LOCALPARTS.has(local),
  };
}

export interface EmailChecks {
  syntax: boolean;
  domain_resolves: boolean | null;
  mx: boolean | null;
  disposable: boolean;
  free_mail: boolean;
  role_based: boolean;
  catch_all: boolean | null;
  provider?: { key: string; result: string; score?: number | null } | null;
}

/**
 * Combine checks into a status. Only a provider "deliverable/valid" result on a non catch-all
 * domain yields "verified". Local checks alone can at best produce "valid_format".
 */
export function deriveEmailStatus(c: EmailChecks): VerificationStatus {
  if (!c.syntax || c.disposable) return "invalid";
  if (c.mx === false || c.domain_resolves === false) return "invalid";
  const r = c.provider?.result?.toLowerCase();
  if (r) {
    if (["valid", "deliverable"].includes(r) && c.catch_all !== true) return "verified";
    if (["invalid", "undeliverable"].includes(r)) return "invalid";
    if (["accept_all", "catch_all", "risky", "webmail", "unknown"].includes(r)) return c.mx ? "valid_format" : "unknown";
  }
  if (c.mx === true) return "valid_format";
  return "unknown";
}
