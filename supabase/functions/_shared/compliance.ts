// Channel eligibility for outreach. Drafting is always allowed; SENDING must check `eligible`.
import { admin } from "./context.ts";

export interface Eligibility {
  channel: string;
  eligible: boolean;
  reasons: string[];
  jurisdiction: string | null;
  requires: string[];
}

const CHANNEL_MAP: Record<string, "email" | "phone" | "whatsapp" | null> = {
  email: "email", whatsapp: "whatsapp", sms: "phone", call_script: "phone", linkedin: null,
};

export async function checkEligibility(p: {
  orgId: string; channel: string; email?: string | null; phone?: string | null; contactId?: string | null; countryIso2?: string | null;
}): Promise<Eligibility> {
  const reasons: string[] = [];
  const requires: string[] = [];
  const ch = CHANNEL_MAP[p.channel];
  const { data: country } = p.countryIso2
    ? await admin.from("geographic_countries").select("compliance").eq("iso2", p.countryIso2).maybeSingle()
    : { data: null };
  const regime = (country?.compliance as { regime?: string } | null)?.regime ?? null;

  if (ch === null) {
    return { channel: p.channel, eligible: true, reasons: ["Manual channel: the user sends it personally on that platform and must follow its terms."], jurisdiction: regime, requires };
  }

  // Suppression (exact value, domain, or 'all')
  const values = [p.email?.toLowerCase(), p.phone, p.email ? "@" + p.email.split("@")[1]?.toLowerCase() : null].filter(Boolean) as string[];
  if (values.length) {
    const { data: sup } = await admin.from("suppression_list").select("channel, value, reason")
      .eq("organization_id", p.orgId).in("value", values);
    const hit = sup?.find((s) => s.channel === "all" || s.channel === ch || (ch === "whatsapp" && s.channel === "phone"));
    if (hit) return { channel: p.channel, eligible: false, reasons: [`Suppressed (${hit.reason})`], jurisdiction: regime, requires };
  }

  // Consent / lawful basis
  let consent: { status: string; lawful_basis: string } | null = null;
  if (p.contactId) {
    const { data } = await admin.from("consent_records").select("status, lawful_basis").eq("contact_id", p.contactId)
      .eq("channel", ch === "phone" ? "phone" : ch).order("captured_at", { ascending: false }).limit(1).maybeSingle();
    consent = data;
  }
  if (consent?.status === "withdrawn") return { channel: p.channel, eligible: false, reasons: ["Consent withdrawn"], jurisdiction: regime, requires };

  if (ch === "whatsapp") {
    if (consent?.status !== "granted" || consent.lawful_basis !== "consent") {
      reasons.push("WhatsApp Business Platform requires the recipient's opt-in before business-initiated messages.");
      requires.push("whatsapp_opt_in", "approved_template");
      return { channel: p.channel, eligible: false, reasons, jurisdiction: regime, requires };
    }
    requires.push("approved_template_outside_24h_window");
  }

  if (ch === "phone" && ["IN-DPDP", "US-CANSPAM", "UK-GDPR", "AU-SPAM", "SG-PDPA", "CA-CASL"].includes(regime ?? "")) {
    requires.push("dnc_registry_check");
    reasons.push("Check the national Do-Not-Call registry before calling or texting.");
  }

  if (!consent || consent.status !== "granted") {
    if (["CA-CASL", "AU-SPAM"].includes(regime ?? "") && ch === "email") {
      return { channel: p.channel, eligible: false, reasons: ["This jurisdiction requires consent (express or implied) before commercial email."], jurisdiction: regime, requires: ["consent"] };
    }
    if (regime === "EU-GDPR" || regime === "UK-GDPR") {
      requires.push("legitimate_interest_assessment");
      reasons.push("GDPR: document a legitimate-interest assessment and include an easy opt-out.");
    }
    if (regime === "IN-DPDP") {
      requires.push("lawful_basis_record");
      reasons.push("DPDP Act: record the lawful basis/notice and honour opt-outs promptly.");
    }
  }

  // Frequency control
  const { data: rule } = await admin.from("outreach_frequency_rules").select("max_messages, window_days").eq("organization_id", p.orgId).eq("channel", p.channel).maybeSingle();
  if (rule && p.contactId) {
    const since = new Date(Date.now() - rule.window_days * 86400_000).toISOString();
    const { count } = await admin.from("outreach_drafts").select("id", { count: "exact", head: true })
      .eq("contact_id", p.contactId).eq("channel", p.channel).eq("status", "sent").gte("updated_at", since);
    if ((count ?? 0) >= rule.max_messages) return { channel: p.channel, eligible: false, reasons: [`Frequency limit reached (${rule.max_messages} per ${rule.window_days} days)`], jurisdiction: regime, requires };
  }

  if (ch === "email") requires.push("unsubscribe_link", "sender_identity");
  return { channel: p.channel, eligible: true, reasons, jurisdiction: regime, requires };
}
