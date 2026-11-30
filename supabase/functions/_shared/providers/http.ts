// Provider HTTP layer: timeout, retry with backoff, DB-backed rate limiting, request/cost logging.
import { admin } from "../context.ts";
import { type CallContext, ProviderError } from "./types.ts";

export class RateLimitedError extends Error {
  constructor(public provider: string, public retryAfterSeconds: number) {
    super(`${provider} rate limit reached; retry in ${retryAfterSeconds}s`);
  }
}

async function checkRateLimit(ctx: CallContext) {
  const since = new Date(Date.now() - 60_000).toISOString();
  const { count } = await admin.from("provider_request_logs")
    .select("id", { count: "exact", head: true })
    .eq("provider_key", ctx.provider.key).gte("created_at", since);
  if ((count ?? 0) >= ctx.provider.rate_limit_per_minute) throw new RateLimitedError(ctx.provider.key, 30);

  if (ctx.provider.monthly_request_quota) {
    const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
    const { count: m } = await admin.from("provider_request_logs")
      .select("id", { count: "exact", head: true })
      .eq("provider_key", ctx.provider.key).gte("created_at", monthStart.toISOString());
    if ((m ?? 0) >= ctx.provider.monthly_request_quota) {
      throw new ProviderError(ctx.provider.key, 429, "Monthly request quota for this provider is exhausted", false);
    }
  }
}

export async function logRequest(ctx: CallContext, operation: string, r: { status?: number; ok: boolean; latency: number; records?: number; error?: string }) {
  const cost = r.ok ? Number(ctx.provider.cost_per_request) || 0 : 0;
  await admin.from("provider_request_logs").insert({
    provider_id: ctx.provider.id, provider_key: ctx.provider.key, organization_id: ctx.orgId, job_id: ctx.jobId ?? null,
    operation, status_code: r.status ?? null, ok: r.ok, latency_ms: r.latency, records_returned: r.records ?? null,
    cost, error: r.error?.slice(0, 1000) ?? null,
  });
  return cost;
}

export interface FetchOpts {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
  countRecords?: (json: unknown) => number;
}

export async function providerFetch<T = unknown>(ctx: CallContext, operation: string, url: string, opts: FetchOpts = {}): Promise<T> {
  await checkRateLimit(ctx);
  const retries = opts.retries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const started = Date.now();
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), opts.timeoutMs ?? 20_000);
    try {
      const res = await fetch(url, {
        method: opts.method ?? "GET",
        headers: { "Content-Type": "application/json", Accept: "application/json", ...(opts.headers ?? {}) },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: ac.signal,
      });
      clearTimeout(t);
      const text = await res.text();
      let data: unknown = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
      if (res.ok) {
        await logRequest(ctx, operation, { status: res.status, ok: true, latency: Date.now() - started, records: opts.countRecords?.(data) });
        return data as T;
      }
      const msg = extractMessage(data) ?? `HTTP ${res.status}`;
      await logRequest(ctx, operation, { status: res.status, ok: false, latency: Date.now() - started, error: msg });
      if (res.status === 429) throw new RateLimitedError(ctx.provider.key, Number(res.headers.get("retry-after")) || 60);
      const retryable = res.status >= 500;
      lastErr = new ProviderError(ctx.provider.key, res.status, msg, retryable);
      if (!retryable) throw lastErr;
    } catch (e) {
      clearTimeout(t);
      if (e instanceof RateLimitedError || (e instanceof ProviderError && !e.retryable)) throw e;
      if (!(e instanceof ProviderError)) {
        const msg = e instanceof Error && e.name === "AbortError" ? "timeout" : String(e);
        await logRequest(ctx, operation, { ok: false, latency: Date.now() - started, error: msg });
        lastErr = new ProviderError(ctx.provider.key, 0, msg, true);
      }
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt + Math.random() * 250));
  }
  throw lastErr;
}

function extractMessage(d: unknown): string | null {
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  if (typeof o.error === "string") return o.error;
  if (o.error && typeof o.error === "object" && typeof (o.error as Record<string, unknown>).message === "string") return (o.error as Record<string, string>).message;
  if (Array.isArray(o.errors) && o.errors[0]) return JSON.stringify(o.errors[0]).slice(0, 300);
  if (typeof o.message === "string") return o.message;
  return null;
}
