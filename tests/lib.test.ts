import { describe, expect, it } from "vitest";
import { employeeRangeFor, normalizeCompanyName, normalizeDomain, normalizePhone } from "@shared/normalize.ts";
import { checkEmailSyntax, deriveEmailStatus } from "@shared/email.ts";
import { categoryFor, icpFromFilters, normalizeWeights, scoreProspect } from "@shared/scoring.ts";
import { companyKeys, matchCompany, safeMergePatch } from "@shared/dedupe.ts";
import { validateCin, validateGstin, validateUdyam } from "@shared/registration.ts";
import { validateFilters } from "@shared/filters.ts";

describe("phone normalisation", () => {
  it("handles Indian mobile formats", () => {
    for (const raw of ["9820012345", "+91 98200 12345", "+91-9820012345", "09820012345", "919820012345", "0091 9820012345"]) {
      expect(normalizePhone(raw, "IN")).toMatchObject({ e164: "+919820012345", line_type: "mobile", status: "valid_format" });
    }
  });
  it("handles Indian landlines with STD code", () => {
    expect(normalizePhone("022 2789 1234", "IN")).toMatchObject({ e164: "+912227891234", line_type: "landline" });
    expect(normalizePhone("1800 123 4567", "IN").line_type).toBe("toll_free");
  });
  it("rejects invalid Indian numbers", () => {
    expect(normalizePhone("12345", "IN").status).toBe("invalid");
    expect(normalizePhone("5820012345", "IN").line_type).not.toBe("mobile");
  });
  it("handles UAE, US, UK, SG, SA", () => {
    expect(normalizePhone("050 123 4567", "AE")).toMatchObject({ e164: "+971501234567", line_type: "mobile" });
    expect(normalizePhone("04 123 4567", "AE")).toMatchObject({ e164: "+97141234567", line_type: "landline" });
    expect(normalizePhone("(415) 555-2671", "US").e164).toBe("+14155552671");
    expect(normalizePhone("+44 7911 123456", "IN")).toMatchObject({ e164: "+447911123456", country_iso2: "GB" });
    expect(normalizePhone("8123 4567", "SG").e164).toBe("+6581234567");
    expect(normalizePhone("0501234567", "SA").e164).toBe("+966501234567");
  });
  it("never claims verified from format alone", () => {
    expect(normalizePhone("9820012345", "IN").status).toBe("valid_format");
  });
});

describe("domains and names", () => {
  it("normalises domains", () => {
    expect(normalizeDomain("https://www.Example.co.in/about?x=1")).toBe("example.co.in");
    expect(normalizeDomain("sales@acme.com")).toBe("acme.com");
    expect(normalizeDomain("not a domain")).toBeNull();
  });
  it("strips legal suffixes like the SQL normaliser", () => {
    expect(normalizeCompanyName("Vashi Realty Pvt. Ltd.")).toBe("vashi realty");
    expect(normalizeCompanyName("ACME Technologies Private Limited")).toBe("acme technologies");
    expect(normalizeCompanyName("Dubai Homes FZ LLC")).toBe("dubai homes");
  });
  it("buckets employee counts", () => {
    expect(employeeRangeFor(8)).toBe("1-10");
    expect(employeeRangeFor(450)).toBe("201-500");
    expect(employeeRangeFor(12000)).toBe("5001+");
    expect(employeeRangeFor(undefined)).toBeUndefined();
  });
});

describe("email checks", () => {
  it("detects syntax, disposable, free and role addresses", () => {
    expect(checkEmailSyntax("ravi.sharma@acme.in")).toMatchObject({ syntax_ok: true, disposable: false, free_mail: false });
    expect(checkEmailSyntax("x@mailinator.com").disposable).toBe(true);
    expect(checkEmailSyntax("info@acme.in").role_based).toBe(true);
    expect(checkEmailSyntax("bad@@acme").syntax_ok).toBe(false);
  });
  it("only provider-confirmed, non catch-all addresses become verified", () => {
    const base = { syntax: true, domain_resolves: true, mx: true, disposable: false, free_mail: false, role_based: false, catch_all: null };
    expect(deriveEmailStatus({ ...base })).toBe("valid_format");
    expect(deriveEmailStatus({ ...base, provider: { key: "hunter", result: "valid" } })).toBe("verified");
    expect(deriveEmailStatus({ ...base, catch_all: true, provider: { key: "hunter", result: "valid" } })).toBe("valid_format");
    expect(deriveEmailStatus({ ...base, provider: { key: "hunter", result: "invalid" } })).toBe("invalid");
    expect(deriveEmailStatus({ ...base, mx: false })).toBe("invalid");
  });
});

describe("scoring", () => {
  const icp = icpFromFilters({ industries: ["Real Estate"], locations: [{ country_iso2: "IN", state: "Maharashtra", city: "Navi Mumbai" }], designations: ["Marketing Head"] });
  const company = { name: "Vashi Realty", industry: "Real Estate", country_iso2: "IN", state: "Maharashtra", city: "Navi Mumbai", website: "https://vashirealty.in", phone_e164: "+912227891234", phone_status: "valid_format" as const };

  it("produces a transparent breakdown that sums to the total", () => {
    const s = scoreProspect(company, { designation: "Marketing Head", email: "a@vashirealty.in", email_status: "verified" }, icp);
    expect(s.breakdown).toHaveLength(6);
    expect(Math.abs(s.breakdown.reduce((a, b) => a + b.points, 0) - s.total)).toBeLessThanOrEqual(1);
    expect(s.total).toBeGreaterThanOrEqual(80);
    expect(s.category).toBe("high_fit");
    expect(s.buying_intent).toBeNull();
    for (const b of s.breakdown) expect(b.reasons.length).toBeGreaterThan(0);
  });
  it("scores off-target companies low", () => {
    const s = scoreProspect({ name: "Bakery", industry: "Restaurants", country_iso2: "AE", city: "Dubai" }, null, icp);
    expect(s.category).toBe("low_fit");
  });
  it("category thresholds", () => {
    expect([categoryFor(80), categoryFor(79), categoryFor(60), categoryFor(40), categoryFor(39)]).toEqual(["high_fit", "good_fit", "good_fit", "moderate_fit", "low_fit"]);
  });
  it("rescales custom weights to 100", () => {
    const w = normalizeWeights({ industry: 50, geography: 50, company_profile: 0, decision_maker: 0, contact_completeness: 0, verification: 0 });
    expect(w.industry + w.geography).toBe(100);
  });
});

describe("duplicate detection", () => {
  const keys = companyKeys({ name: "Vashi Realty Pvt Ltd", website: "https://www.vashirealty.in", phone_e164: "+912227891234", provider_key: "apollo", provider_record_id: "abc" });
  it("matches on domain as exact", () => {
    expect(matchCompany(keys, [{ id: "1", domain: "vashirealty.in" }])).toMatchObject({ id: "1", confidence: "exact" });
  });
  it("matches on phone as strong", () => {
    expect(matchCompany(keys, [{ id: "2", phone_e164: "+912227891234" }])?.confidence).toBe("strong");
  });
  it("name-only matches are only 'possible' unless the city matches", () => {
    expect(matchCompany(keys, [{ id: "3", normalized_name: "vashi realty" }])?.confidence).toBe("possible");
    expect(matchCompany(keys, [{ id: "3", normalized_name: "vashi realty", city: "Navi Mumbai" }], "Navi Mumbai")?.confidence).toBe("strong");
  });
  it("merge never overwrites existing values unless asked", () => {
    const { patch, changed } = safeMergePatch({ name: "A", phone: "+91", city: null } as Record<string, unknown>, { name: "B", phone: "", city: "Pune" });
    expect(patch).toEqual({ city: "Pune" });
    expect(changed).toEqual(["city"]);
  });
});

describe("Indian registration formats", () => {
  it("validates GSTIN checksum", () => {
    expect(validateGstin("27AAPFU0939F1ZV").valid).toBe(true);
    expect(validateGstin("27AAPFU0939F1ZX").valid).toBe(false);
    expect(validateGstin("123").valid).toBe(false);
  });
  it("validates CIN and Udyam formats", () => {
    expect(validateCin("U72200MH2009PTC123456").valid).toBe(true);
    expect(validateCin("X72200MH2009PTC123456").valid).toBe(false);
    expect(validateUdyam("UDYAM-MH-26-0012345").valid).toBe(true);
  });
});

describe("filter validation", () => {
  it("accepts a multi-country India + UAE search", () => {
    const r = validateFilters({ industries: ["Real Estate"], locations: [{ country_iso2: "in", city: "Navi Mumbai", postal_code: "400703" }, { country_iso2: "AE", city: "Dubai" }] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.filters.locations?.map((l) => l.country_iso2)).toEqual(["IN", "AE"]);
  });
  it("rejects bad PIN codes and empty searches", () => {
    expect(validateFilters({ locations: [{ country_iso2: "IN", postal_code: "0400703" }] }).ok).toBe(false);
    expect(validateFilters({}).ok).toBe(false);
  });
});
