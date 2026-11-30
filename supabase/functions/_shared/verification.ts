// Email + phone verification orchestration.
import { admin } from "./context.ts";
import { checkEmailSyntax, deriveEmailStatus, type EmailChecks } from "./lib/email.ts";
import { normalizePhone } from "./lib/normalize.ts";
import type { VerificationStatus } from "./lib/types.ts";
import { providersFor } from "./providers/registry.ts";

/** MX + A lookups via DNS-over-HTTPS (works in the Edge runtime without raw sockets). */
async function dnsHas(name: string, type: "MX" | "A"): Promise<boolean | null> {
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
    });
    if (!res.ok) return null;
    const j = await res.json();
    if (j.Status === 3) return false; // NXDOMAIN
    return Array.isArray(j.Answer) && j.Answer.length > 0;
  } catch {
    return null;
  }
}

export interface EmailVerification {
  email: string;
  status: VerificationStatus;
  checks: EmailChecks;
  provider_key: string | null;
  provider_charged: boolean;
}

/** Run local checks, then a provider check if one is usable. `useProvider=false` keeps it free. */
export async function verifyEmail(email: string, orgId: string, useProvider: boolean): Promise<EmailVerification> {
  const syn = checkEmailSyntax(email);
  const checks: EmailChecks = {
    syntax: syn.syntax_ok, domain_resolves: null, mx: null, disposable: syn.disposable,
    free_mail: syn.free_mail, role_based: syn.role_based, catch_all: null, provider: null,
  };
  if (syn.syntax_ok && !syn.disposable && syn.domain) {
    checks.mx = await dnsHas(syn.domain, "MX");
    if (checks.mx === false) checks.domain_resolves = await dnsHas(syn.domain, "A");
    else checks.domain_resolves = checks.mx;
  }

  let providerKey: string | null = null;
  let charged = false;
  if (useProvider && checks.syntax && !checks.disposable && checks.mx !== false) {
    const { usable } = await providersFor("email_verify", orgId);
    for (const p of usable) {
      if (!p.adapter.verifyEmail) continue;
      try {
        const r = await p.adapter.verifyEmail(p.ctx, syn.email);
        checks.provider = { key: p.row.key, result: r.result, score: r.score ?? null };
        checks.catch_all = r.catch_all ?? checks.catch_all;
        if (r.mx != null) checks.mx = r.mx;
        if (r.disposable) checks.disposable = true;
        providerKey = p.row.key;
        charged = true;
        break;
      } catch (e) {
        console.error("email verify provider failed", p.row.key, e instanceof Error ? e.message : e);
      }
    }
  }
  return { email: syn.email, status: deriveEmailStatus(checks), checks, provider_key: providerKey, provider_charged: charged };
}

export interface PhoneVerification {
  value: string;
  e164: string | null;
  status: VerificationStatus;
  checks: Record<string, unknown>;
  provider_key: string | null;
}

/**
 * Phone verification: format/country/line-type locally. No authorised phone-validation provider is
 * configured by default, so the best status reachable here is 'valid_format' (never 'verified').
 * Plug a provider in via the `phone_verify` capability to reach 'verified'.
 */
export async function verifyPhone(raw: string, defaultCountry: string, orgId: string): Promise<PhoneVerification> {
  const r = normalizePhone(raw, defaultCountry);
  const { usable, waiting } = await providersFor("phone_verify", orgId);
  return {
    value: raw, e164: r.e164, status: r.status,
    checks: {
      country_code: r.country_iso2, format_valid: r.status === "valid_format", line_type: r.line_type, reason: r.reason ?? null,
      provider: usable.length ? "available_not_implemented" : null,
      provider_waiting: waiting.map((w) => w.reason),
    },
    provider_key: null,
  };
}

export async function recordVerification(p: {
  orgId: string; companyId?: string | null; contactId?: string | null; channel: "email" | "phone";
  value: string; status: VerificationStatus; checks: unknown; providerKey: string | null;
}) {
  await admin.from("prospect_verifications").insert({
    organization_id: p.orgId, company_id: p.companyId ?? null, contact_id: p.contactId ?? null,
    channel: p.channel, value: p.value, status: p.status, checks: p.checks, provider_key: p.providerKey,
  });
}
