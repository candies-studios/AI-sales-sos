// Auth + tenant resolution. Every user-facing function calls getContext() first.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { HttpError } from "./http.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// Projects on the new API keys expose SUPABASE_PUBLISHABLE_KEY; older ones SUPABASE_ANON_KEY.
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY")!;

/** Service-role client: bypasses RLS. Only use after authorisation checks. */
export const admin: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export type OrgRole = "owner" | "admin" | "manager" | "member";

export interface Context {
  userId: string;
  orgId: string;
  role: OrgRole;
  isPlatformAdmin: boolean;
  /** Client acting as the user (RLS enforced) — prefer this for reads. */
  db: SupabaseClient;
  plan: PlanInfo;
}

export interface PlanInfo {
  key: string;
  features: Record<string, unknown>;
  max_bulk_job_size: number;
  monthly_credits: number;
}

export async function getUser(req: Request): Promise<{ userId: string; db: SupabaseClient; isPlatformAdmin: boolean }> {
  const auth = req.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ")) throw new HttpError(401, "unauthorized", "Sign in required");
  const db = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.auth.getUser(auth.slice(7));
  if (error || !data.user) throw new HttpError(401, "unauthorized", "Session expired — sign in again");
  const { data: pa } = await admin.from("platform_admins").select("user_id").eq("user_id", data.user.id).maybeSingle();
  return { userId: data.user.id, db, isPlatformAdmin: !!pa };
}

export async function getContext(req: Request, opts: { roles?: OrgRole[] } = {}): Promise<Context> {
  const { userId, db, isPlatformAdmin } = await getUser(req);
  const orgId = req.headers.get("x-organization-id");
  if (!orgId || !/^[0-9a-f-]{36}$/i.test(orgId)) throw new HttpError(400, "missing_org", "x-organization-id header is required");

  const { data: m } = await admin.from("organization_members")
    .select("role").eq("organization_id", orgId).eq("user_id", userId).maybeSingle();
  if (!m) throw new HttpError(403, "forbidden", "You are not a member of this organization");
  const role = m.role as OrgRole;
  if (opts.roles && !opts.roles.includes(role)) throw new HttpError(403, "forbidden", "Your role does not allow this action");

  return { userId, orgId, role, isPlatformAdmin, db, plan: await getPlan(orgId) };
}

export async function getPlan(orgId: string): Promise<PlanInfo> {
  const { data } = await admin.from("sourcing_credits")
    .select("custom_limits, sourcing_plans(key, features, max_bulk_job_size, monthly_credits)")
    .eq("organization_id", orgId).maybeSingle();
  // deno-lint-ignore no-explicit-any
  const p = (data?.sourcing_plans ?? null) as any;
  const custom = (data?.custom_limits ?? {}) as Record<string, unknown>;
  const base: PlanInfo = p
    ? { key: p.key, features: p.features ?? {}, max_bulk_job_size: p.max_bulk_job_size, monthly_credits: p.monthly_credits }
    : { key: "none", features: {}, max_bulk_job_size: 0, monthly_credits: 0 };
  return {
    ...base,
    features: { ...base.features, ...((custom.features as Record<string, unknown>) ?? {}) },
    max_bulk_job_size: (custom.max_bulk_job_size as number) ?? base.max_bulk_job_size,
  };
}

export function requireFeature(ctx: Context, feature: string) {
  if (!ctx.plan.features[feature]) {
    throw new HttpError(402, "plan_upgrade_required", `Your plan does not include ${feature.replace(/_/g, " ")}. Upgrade to continue.`);
  }
}

export async function audit(orgId: string | null, actorId: string | null, action: string, entity?: { type: string; id?: string }, metadata: Record<string, unknown> = {}) {
  const { error } = await admin.from("sourcing_audit_logs").insert({
    organization_id: orgId, actor_id: actorId, action, entity_type: entity?.type ?? null, entity_id: entity?.id ?? null, metadata,
  });
  if (error) console.error("audit log failed", error.message);
}
