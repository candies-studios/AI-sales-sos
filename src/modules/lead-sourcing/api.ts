import { supabase } from "@/lib/supabase";
import type { NormalizedCompany, NormalizedContact, SearchFilters } from "@shared/types.ts";

export class ApiError extends Error {
  constructor(public code: string, message: string, public status?: number, public details?: unknown) { super(message); }
}

let currentOrgId: string | null = null;
export function setApiOrg(id: string | null) { currentOrgId = id; }

export async function invoke<T>(fn: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke(fn, {
    body,
    headers: currentOrgId ? { "x-organization-id": currentOrgId } : {},
  });
  if (error) {
    // FunctionsHttpError carries the Response in `context`
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.json === "function") {
      try {
        const j = await ctx.json();
        throw new ApiError(j.error ?? "error", j.message ?? error.message, ctx.status, j.details);
      } catch (e) {
        if (e instanceof ApiError) throw e;
      }
    }
    throw new ApiError("network", error.message);
  }
  return data as T;
}

// ---- Typed endpoints -------------------------------------------------------
export type SearchResult = (NormalizedCompany & NormalizedContact) & { _index: number; _existing_id: string | null; _storable: boolean };

export interface SearchResponse {
  search_id?: string;
  results: SearchResult[];
  next_cursors: Record<string, unknown>;
  providers_used: string[];
  waiting_providers: { key: string; reason: string }[];
  errors?: { provider: string; message: string }[];
  credits_used?: number;
  message?: string;
}

export const api = {
  search: (p: { filters: SearchFilters; search_type: "company" | "contact"; cursors?: Record<string, unknown>; page_size?: number; idempotency_key: string; saved_search_id?: string; campaign_id?: string }) =>
    invoke<SearchResponse>("ls-search", p),
  saveResults: (p: { search_id: string; indexes: number[]; dedupe_strategy: string; campaign_id?: string | null }) =>
    invoke<{ created: number; updated: number; duplicate_skipped: number; failed: number; company_ids: string[]; errors: string[] }>("ls-prospects-save", p),
  jobEstimate: (p: { filters: SearchFilters; requested_quantity: number; options: Record<string, unknown>; name?: string; campaign_id?: string | null; idempotency_key: string }) =>
    invoke<{ job: Job }>("ls-job", { action: "estimate", ...p }),
  jobAction: (action: "confirm" | "pause" | "resume" | "cancel" | "retry", job_id: string, extra: Record<string, unknown> = {}) =>
    invoke<{ job: Job }>("ls-job", { action, job_id, ...extra }),
  findContacts: (company_id: string, designations?: string[], limit = 5) =>
    invoke<{ created: number; contacts: { name: string; outcome: string }[]; errors: string[]; waiting_providers: { key: string; reason: string }[]; message?: string }>("ls-find-contacts", { action: "discover", company_id, designations, limit }),
  revealContact: (contact_id: string) => invoke<{ revealed: boolean; message?: string }>("ls-find-contacts", { action: "reveal", contact_id }),
  enrich: (company_ids: string[], target_service: string | undefined, idempotency_key: string) =>
    invoke<{ results: { company_id: string; ok: boolean; error?: string }[] }>("ls-enrich", { company_ids, target_service, idempotency_key }),
  verify: (p: { contact_ids?: string[]; company_ids?: string[]; channels: ("email" | "phone")[]; use_provider: boolean; idempotency_key: string }) =>
    invoke<{ results: unknown[] }>("ls-verify", p),
  rescore: (company_ids: string[]) => invoke<{ rescored: number }>("ls-score", { company_ids }),
  crmTransfer: (p: { items: { company_id: string; contact_id?: string | null }[]; pipeline_id?: string; stage_id?: string; assigned_to?: string; tags?: string[]; follow_up?: { title: string; due_at: string }; campaign_source?: string }) =>
    invoke<{ transferred: number; already_in_crm: number; failed: number; errors: string[] }>("ls-crm-transfer", p),
  outreach: (p: { company_id: string; contact_id?: string | null; channel: string; purpose: string; tone: string; language: string; length: string; product_context: string; idempotency_key: string; campaign_id?: string | null }) =>
    invoke<{ draft: OutreachDraft; personalization_used: string[] }>("ls-outreach", p),
  import: (p: { rows: Record<string, unknown>[]; mapping: Record<string, string>; default_country: string; dedupe_strategy: string; campaign_id?: string | null; lawful_basis_confirmed: boolean; file_name?: string }) =>
    invoke<{ created: number; updated: number; duplicate_skipped: number; failed: number; contacts_created: number; row_errors: { row: number; error: string }[] }>("ls-import", p),
  providers: () => invoke<ProvidersResponse>("ls-providers", {}),
  admin: <T = unknown>(action: string, p: Record<string, unknown> = {}) => invoke<T>("ls-admin", { action, ...p }),
};

export interface Job {
  id: string; name: string; status: string; requested_quantity: number; estimated_credits: number; credits_used: number;
  processed_count: number; created_count: number; updated_count: number; duplicate_count: number; failed_count: number;
  exhausted: boolean; last_error: string | null; created_at: string; finished_at: string | null;
  estimate: { available: number | null; expected_records: number; breakdown: Record<string, number>; estimated_credits: number; balance: number; sufficient: boolean; estimated_provider_cost: number; providers: string[]; waiting: { key: string; reason: string }[]; excluded: { key: string; reason: string }[]; notes: string[] };
}

export interface OutreachDraft {
  id: string; channel: string; purpose: string; subject: string | null; body: string; status: string; language: string;
  eligibility: { eligible: boolean; reasons: string[]; requires: string[]; jurisdiction: string | null };
  created_at: string; company_id: string; contact_id: string | null;
}

export interface ProvidersResponse {
  providers: { key: string; name: string; capabilities: string[]; is_active: boolean; has_credentials: boolean; usable: boolean; waiting_for: string | null; allow_content_storage: boolean }[];
  ai: { configured: boolean; model: string; waiting_for: string | null };
  crm: { configured: boolean; waiting_for: string | null };
  worker: { configured: boolean; waiting_for: string | null };
}
