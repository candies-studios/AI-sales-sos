// Credit operations — always via SECURITY DEFINER SQL functions (atomic, idempotent).
import { admin } from "./context.ts";
import { HttpError } from "./http.ts";

export type CreditAction =
  | "company_discovery" | "contact_discovery" | "contact_reveal" | "email_verification"
  | "phone_verification" | "ai_enrichment" | "ai_research" | "ai_outreach";

export interface ConsumeResult { ok: boolean; charged?: number; balance?: number; replayed?: boolean; error?: string; required?: number; low_balance?: boolean }

export async function consumeCredits(p: {
  orgId: string; userId?: string | null; action: CreditAction; quantity: number; idempotencyKey: string;
  referenceType?: string; referenceId?: string; metadata?: Record<string, unknown>;
}): Promise<ConsumeResult> {
  if (p.quantity <= 0) return { ok: true, charged: 0 };
  const { data, error } = await admin.rpc("ls_consume_credits", {
    p_org: p.orgId, p_action: p.action, p_quantity: p.quantity, p_idempotency_key: p.idempotencyKey,
    p_user: p.userId ?? null, p_reference_type: p.referenceType ?? null, p_reference_id: p.referenceId ?? null,
    p_metadata: p.metadata ?? {},
  });
  if (error) throw new HttpError(500, "credit_error", error.message);
  return data as ConsumeResult;
}

/** Throws a 402 with a clear message if credits are insufficient. */
export async function requireCredits(p: Parameters<typeof consumeCredits>[0]): Promise<ConsumeResult> {
  const r = await consumeCredits(p);
  if (!r.ok) {
    if (r.error === "no_credit_account") throw new HttpError(402, "no_credit_account", "No sourcing plan is active for this organization.");
    throw new HttpError(402, "insufficient_credits", `This needs ${r.required} credits; you have ${r.balance ?? 0}.`, r);
  }
  return r;
}

export async function refundCredits(orgId: string, idempotencyKey: string, note: string) {
  const { error } = await admin.rpc("ls_refund_credits", { p_org: orgId, p_idempotency_key: idempotencyKey, p_note: note });
  if (error) console.error("refund failed", idempotencyKey, error.message);
}

export async function creditCost(action: CreditAction): Promise<number> {
  const { data } = await admin.from("sourcing_credit_costs").select("credits").eq("action", action).maybeSingle();
  return data?.credits ?? 0;
}

export async function creditBalance(orgId: string): Promise<number> {
  const { data } = await admin.from("sourcing_credits").select("balance, purchased_balance").eq("organization_id", orgId).maybeSingle();
  return (data?.balance ?? 0) + (data?.purchased_balance ?? 0);
}
