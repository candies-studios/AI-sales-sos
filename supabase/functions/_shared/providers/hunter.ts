// Hunter.io adapter — https://hunter.io/api-documentation/v2
//  domain search  : GET /domain-search?domain=..   (professional emails found publicly for a domain)
//  email verifier : GET /email-verifier?email=..
import type { NormalizedContact } from "../lib/types.ts";
import { normalizePhone, splitName } from "../lib/normalize.ts";
import { providerFetch } from "./http.ts";
import type { CallContext, ContactQuery, EmailVerifyResult, Page, SourcingProvider } from "./types.ts";

const base = (ctx: CallContext) => ctx.provider.base_url ?? "https://api.hunter.io/v2";
// deno-lint-ignore no-explicit-any
type Any = any;

const SENIORITY_FOR_TITLES = (titles: string[] = []): string | undefined => {
  const t = titles.join(" ").toLowerCase();
  if (/founder|owner|proprietor|ceo|chief|managing director|partner|president/.test(t)) return "executive";
  if (/head|director|vp|vice/.test(t)) return "executive,senior";
  if (/manager/.test(t)) return "senior";
  return undefined;
};

export const hunter: SourcingProvider = {
  key: "hunter",

  async searchContacts(ctx, q: ContactQuery, cursor, pageSize): Promise<Page<NormalizedContact>> {
    if (!q.company?.domain) return { records: [], next: null };
    const offset = typeof cursor === "number" ? cursor : 0;
    const limit = Math.min(100, pageSize);
    const params = new URLSearchParams({ domain: q.company.domain, type: "personal", limit: String(limit), offset: String(offset), api_key: ctx.apiKey });
    const sen = SENIORITY_FOR_TITLES(q.designations);
    if (sen) params.set("seniority", sen);

    const data = await providerFetch<Any>(ctx, "domain_search", `${base(ctx)}/domain-search?${params}`, {
      countRecords: (d: Any) => d?.data?.emails?.length ?? 0,
    });
    const d = data?.data ?? {};
    const keep = ctx.provider.config.allow_content_storage !== false;
    const emails: Any[] = d.emails ?? [];
    const records: NormalizedContact[] = emails
      .filter((e) => e.first_name || e.last_name)
      .map((e) => {
        const name = [e.first_name, e.last_name].filter(Boolean).join(" ");
        const ph = e.phone_number ? normalizePhone(e.phone_number, d.country ?? "IN") : null;
        return {
          provider_key: "hunter",
          provider_record_id: `${q.company!.domain}:${e.value}`,
          company_domain: q.company!.domain!,
          company_name: d.organization ?? undefined,
          full_name: name,
          ...splitName(name),
          designation: e.position ?? undefined,
          seniority: e.seniority ?? undefined,
          department: e.department ?? undefined,
          email: e.value?.toLowerCase(),
          // Hunter's per-email "verification.status" is reported but we re-verify before marking verified.
          email_status: e.verification?.status === "valid" ? "verified" : "unverified",
          email_origin: "provider",
          phone_raw: e.phone_number ?? undefined,
          phone_e164: ph?.e164 ?? undefined,
          profile_url: e.linkedin ?? undefined,
          raw: keep ? e : undefined,
        } satisfies NormalizedContact;
      });
    const total = data?.meta?.results ?? null;
    return { records, next: total != null && offset + limit < total ? offset + limit : null, total_available: total };
  },

  async verifyEmail(ctx, email): Promise<EmailVerifyResult> {
    const params = new URLSearchParams({ email, api_key: ctx.apiKey });
    const data = await providerFetch<Any>(ctx, "email_verify", `${base(ctx)}/email-verifier?${params}`, {
      timeoutMs: 30_000, countRecords: () => 1,
    });
    const d = data?.data ?? {};
    return {
      result: d.status ?? d.result ?? "unknown", // valid | invalid | accept_all | webmail | disposable | unknown
      score: d.score ?? null,
      catch_all: d.accept_all ?? (d.status === "accept_all" ? true : null),
      mx: d.mx_records ?? null,
      disposable: d.disposable ?? null,
    };
  },

  async testConnection(ctx) {
    try {
      const data = await providerFetch<Any>(ctx, "health", `${base(ctx)}/account?api_key=${encodeURIComponent(ctx.apiKey)}`, { retries: 0 });
      const req = data?.data?.requests;
      return { ok: true, message: req ? `Connected. Searches used: ${req.searches?.used}/${req.searches?.available}` : "Connected" };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  },
};
