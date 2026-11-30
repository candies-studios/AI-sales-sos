import type { NormalizedCompany, NormalizedContact, SearchFilters } from "../lib/types.ts";

export type Capability =
  | "company_search" | "contact_search" | "contact_reveal" | "domain_search" | "email_verify" | "phone_verify" | "import";

export interface ProviderRow {
  id: string;
  key: string;
  name: string;
  capabilities: Capability[];
  is_active: boolean;
  base_url: string | null;
  secret_env_name: string | null;
  rate_limit_per_minute: number;
  monthly_request_quota: number | null;
  cost_per_request: number;
  supported_countries: string[];
  priority: number;
  config: { allow_content_storage?: boolean; [k: string]: unknown };
}

export interface CallContext {
  orgId: string | null;
  jobId?: string | null;
  provider: ProviderRow;
  apiKey: string;
}

export interface Page<T> {
  records: T[];
  /** Opaque cursor for the next page, or null when exhausted. */
  next: unknown | null;
  total_available?: number | null;
}

export interface ContactQuery {
  company?: { domain?: string | null; name?: string | null; provider_record_id?: string | null };
  designations?: string[];
  locations?: SearchFilters["locations"];
}

export interface EmailVerifyResult {
  result: string;               // provider status string, e.g. 'valid' | 'invalid' | 'accept_all'
  score?: number | null;
  catch_all?: boolean | null;
  mx?: boolean | null;
  disposable?: boolean | null;
}

export interface SourcingProvider {
  key: string;
  searchCompanies?(ctx: CallContext, filters: SearchFilters, cursor: unknown | null, pageSize: number): Promise<Page<NormalizedCompany>>;
  searchContacts?(ctx: CallContext, q: ContactQuery, cursor: unknown | null, pageSize: number): Promise<Page<NormalizedContact>>;
  /** Reveal business email/phone for a contact (usually costs provider credits). */
  revealContact?(ctx: CallContext, contact: NormalizedContact): Promise<NormalizedContact | null>;
  verifyEmail?(ctx: CallContext, email: string): Promise<EmailVerifyResult>;
  testConnection(ctx: CallContext): Promise<{ ok: boolean; message: string }>;
}

export class ProviderError extends Error {
  constructor(public provider: string, public status: number, message: string, public retryable: boolean) {
    super(`[${provider}] ${message}`);
  }
}

export class MissingCredentialsError extends Error {
  constructor(public provider: string, public envName: string | null) {
    super(`${provider} is waiting for credentials${envName ? ` (set the ${envName} secret)` : ""}`);
  }
}
