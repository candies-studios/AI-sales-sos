// Central provider registry. Adding a provider = write an adapter + insert a sourcing_providers row.
import { admin } from "../context.ts";
import { apollo } from "./apollo.ts";
import { hunter } from "./hunter.ts";
import { googlePlaces } from "./googlePlaces.ts";
import { type CallContext, type Capability, MissingCredentialsError, type ProviderRow, type SourcingProvider } from "./types.ts";

const ADAPTERS: Record<string, SourcingProvider> = {
  apollo, hunter, google_places: googlePlaces,
};

export interface ResolvedProvider {
  row: ProviderRow;
  adapter: SourcingProvider;
  ctx: CallContext;
}

export interface ProviderStatus {
  key: string;
  name: string;
  capabilities: Capability[];
  is_active: boolean;
  has_credentials: boolean;
  adapter_available: boolean;
  usable: boolean;
  waiting_for: string | null;
  allow_content_storage: boolean;
}

function apiKeyFor(row: ProviderRow): string | null {
  if (!row.secret_env_name) return "";
  const v = Deno.env.get(row.secret_env_name);
  return v && v.trim() ? v.trim() : null;
}

export async function loadProviderRows(): Promise<ProviderRow[]> {
  const { data, error } = await admin.from("sourcing_providers").select("*").order("priority");
  if (error) throw error;
  return (data ?? []) as ProviderRow[];
}

export async function providerStatuses(): Promise<ProviderStatus[]> {
  const rows = await loadProviderRows();
  return rows.map((r) => {
    const key = apiKeyFor(r);
    const adapter = !!ADAPTERS[r.key] || r.key === "internal_email_check" || r.key === "csv_import";
    const has = key !== null;
    return {
      key: r.key, name: r.name, capabilities: r.capabilities, is_active: r.is_active,
      has_credentials: has, adapter_available: adapter, usable: r.is_active && has && adapter,
      waiting_for: !has ? `Secret ${r.secret_env_name} not set` : !r.is_active ? "Disabled by platform admin" : null,
      allow_content_storage: r.config?.allow_content_storage !== false,
    };
  });
}

/**
 * Return usable providers for a capability, in priority order.
 * Providers that are active but missing credentials are reported in `waiting`.
 */
export async function providersFor(
  capability: Capability, orgId: string | null, opts: { jobId?: string | null; only?: string[]; country?: string[] } = {},
): Promise<{ usable: ResolvedProvider[]; waiting: { key: string; reason: string }[] }> {
  const rows = await loadProviderRows();
  const usable: ResolvedProvider[] = [];
  const waiting: { key: string; reason: string }[] = [];
  for (const row of rows) {
    if (!row.capabilities.includes(capability)) continue;
    if (opts.only?.length && !opts.only.includes(row.key)) continue;
    const adapter = ADAPTERS[row.key];
    if (!adapter) continue;
    if (!row.is_active) continue;
    if (row.supported_countries?.length && opts.country?.length && !opts.country.some((c) => row.supported_countries.includes(c))) continue;
    const key = apiKeyFor(row);
    if (key === null) { waiting.push({ key: row.key, reason: new MissingCredentialsError(row.name, row.secret_env_name).message }); continue; }
    usable.push({ row, adapter, ctx: { orgId, jobId: opts.jobId ?? null, provider: row, apiKey: key } });
  }
  return { usable, waiting };
}

export async function providerByKey(key: string, orgId: string | null, jobId?: string | null): Promise<ResolvedProvider> {
  const rows = await loadProviderRows();
  const row = rows.find((r) => r.key === key);
  const adapter = ADAPTERS[key];
  if (!row || !adapter) throw new Error(`Unknown provider ${key}`);
  const apiKey = apiKeyFor(row);
  if (apiKey === null) throw new MissingCredentialsError(row.name, row.secret_env_name);
  return { row, adapter, ctx: { orgId, jobId: jobId ?? null, provider: row, apiKey } };
}
