// Shared, runtime-agnostic types (used by Edge Functions and the React app).

export type VerificationStatus = "verified" | "valid_format" | "unverified" | "invalid" | "unknown";
export type ScoreCategory = "high_fit" | "good_fit" | "moderate_fit" | "low_fit";
export type SearchType = "company" | "contact";

export const EMPLOYEE_RANGES = [
  "1-10", "11-50", "51-200", "201-500", "501-1000", "1001-5000", "5001+",
] as const;
export type EmployeeRange = (typeof EMPLOYEE_RANGES)[number];

export const DECISION_MAKER_TITLES = [
  "Founder", "Co-Founder", "Proprietor", "Partner", "CEO", "Managing Director", "Director",
  "Marketing Head", "Sales Head", "Business Development Head", "Procurement Manager",
  "Purchase Manager", "Operations Head", "HR Head",
] as const;

export interface LocationFilter {
  country_iso2: string;          // "IN"
  state?: string;                // "Maharashtra"
  city?: string;                 // "Navi Mumbai"
  district?: string;
  postal_code?: string;          // PIN code for India
  locality?: string;             // "Vashi", "TTC MIDC"
}

export interface SearchFilters {
  // A. Company
  company_name?: string;
  industries?: string[];         // industry names (top level)
  sub_industries?: string[];
  website?: string;
  keywords?: string[];
  description_contains?: string;
  business_model?: string;
  market_type?: "b2b" | "b2c" | "b2b2c";
  employee_ranges?: EmployeeRange[];
  // B. Location (OR across entries; multiple countries allowed)
  locations?: LocationFilter[];
  // C. Decision makers
  designations?: string[];
  // E. Contact availability
  require_email?: boolean;
  require_phone?: boolean;
  require_website?: boolean;
  require_decision_maker?: boolean;
  require_email_verified?: boolean;
  require_phone_verified?: boolean;
  // Context for AI relevance
  target_service?: string;
}

export interface Provenanced<T> {
  value: T;
  source: string;                // provider key or 'user'
  verified: boolean;
}

/** Normalised company record emitted by every provider adapter. Missing data stays undefined — never invented. */
export interface NormalizedCompany {
  provider_key: string;
  provider_record_id: string;
  name: string;
  domain?: string;
  website?: string;
  industry?: string;
  sub_industry?: string;
  description?: string;
  keywords?: string[];
  employee_count?: number;
  employee_range?: EmployeeRange;
  founded_year?: number;
  country_iso2?: string;
  state?: string;
  city?: string;
  district?: string;
  postal_code?: string;
  locality?: string;
  address?: string;
  phone_raw?: string;
  phone_e164?: string;
  public_email?: string;
  social_profiles?: Record<string, string>;
  registration?: Record<string, Provenanced<string>>;
  raw?: unknown;                 // omitted when provider terms forbid retention
}

export interface NormalizedContact {
  provider_key: string;
  provider_record_id: string;
  company_provider_record_id?: string;
  company_domain?: string;
  company_name?: string;
  full_name: string;
  first_name?: string;
  last_name?: string;
  designation?: string;
  seniority?: string;
  department?: string;
  email?: string;
  email_status?: VerificationStatus;
  email_origin?: "provider" | "user" | "inferred";
  phone_raw?: string;
  phone_e164?: string;
  profile_url?: string;
  country_iso2?: string;
  city?: string;
  raw?: unknown;
}

export interface ScoringWeights {
  industry: number;
  geography: number;
  company_profile: number;
  decision_maker: number;
  contact_completeness: number;
  verification: number;
}

export const DEFAULT_WEIGHTS: ScoringWeights = {
  industry: 25, geography: 15, company_profile: 20, decision_maker: 20, contact_completeness: 10, verification: 10,
};

export interface IcpDefinition {
  industries?: string[];
  sub_industries?: string[];
  countries?: string[];
  states?: string[];
  cities?: string[];
  employee_ranges?: string[];
  designations?: string[];
  keywords?: string[];
  market_type?: string;
}
