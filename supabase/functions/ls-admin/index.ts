// POST /ls-admin — platform super-admin operations. Every call is audited.
import { admin, audit, getUser } from "../_shared/context.ts";
import { handler, HttpError, json, requireString, requireUuid } from "../_shared/http.ts";
import { providerByKey, providerStatuses } from "../_shared/providers/registry.ts";

Deno.serve(handler(async (req, body) => {
  const { userId, isPlatformAdmin } = await getUser(req);
  if (!isPlatformAdmin) throw new HttpError(403, "forbidden", "Platform administrators only");
  const action = requireString(body, "action", 40);
  const done = async (result: unknown, meta: Record<string, unknown> = {}) => {
    await audit(null, userId, `admin.${action}`, undefined, meta);
    return json(req, result);
  };

  switch (action) {
    case "overview": {
      const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
      const [{ count: orgs }, { count: jobsRunning }, { count: jobsFailed }, { data: logs }, providers] = await Promise.all([
        admin.from("organizations").select("id", { count: "exact", head: true }),
        admin.from("sourcing_jobs").select("id", { count: "exact", head: true }).in("status", ["queued", "running"]),
        admin.from("sourcing_jobs").select("id", { count: "exact", head: true }).eq("status", "failed"),
        admin.from("provider_request_logs").select("provider_key, ok, cost, latency_ms").gte("created_at", monthStart.toISOString()).limit(50000),
        providerStatuses(),
      ]);
      const usage: Record<string, { requests: number; errors: number; cost: number; avg_latency: number }> = {};
      for (const l of logs ?? []) {
        const u = usage[l.provider_key] ??= { requests: 0, errors: 0, cost: 0, avg_latency: 0 };
        u.requests++; if (!l.ok) u.errors++; u.cost += Number(l.cost) || 0; u.avg_latency += l.latency_ms ?? 0;
      }
      for (const u of Object.values(usage)) u.avg_latency = u.requests ? Math.round(u.avg_latency / u.requests) : 0;
      return json(req, { organizations: orgs, jobs_running: jobsRunning, jobs_failed: jobsFailed, provider_usage: usage, providers });
    }
    case "list_orgs": {
      const { data } = await admin.from("organizations").select("id, name, created_at, sourcing_credits(balance, purchased_balance, monthly_allocation, plan_id, sourcing_plans(key, name))").order("created_at", { ascending: false }).limit(500);
      return json(req, { organizations: data });
    }
    case "list_providers": {
      const { data } = await admin.from("sourcing_providers").select("*").order("priority");
      return json(req, { providers: data, statuses: await providerStatuses() });
    }
    case "update_provider": {
      const key = requireString(body, "key", 50);
      const patch = body.patch as Record<string, unknown>;
      const allowed = ["is_active", "rate_limit_per_minute", "monthly_request_quota", "cost_per_request", "priority", "supported_countries", "config", "base_url"];
      const clean = Object.fromEntries(Object.entries(patch ?? {}).filter(([k]) => allowed.includes(k)));
      if (!Object.keys(clean).length) throw new HttpError(400, "invalid_input", "Nothing to update");
      const { data, error } = await admin.from("sourcing_providers").update(clean).eq("key", key).select("*").single();
      if (error) throw new HttpError(400, "update_failed", error.message);
      return done({ provider: data }, { key, fields: Object.keys(clean) });
    }
    case "test_provider": {
      const key = requireString(body, "key", 50);
      try {
        const p = await providerByKey(key, null);
        const r = await p.adapter.testConnection(p.ctx);
        await admin.from("provider_connections").update({ status: r.ok ? "connected" : "error", last_checked_at: new Date().toISOString(), last_error: r.ok ? null : r.message })
          .eq("provider_id", p.row.id).is("organization_id", null);
        return done(r, { key, ok: r.ok });
      } catch (e) {
        return done({ ok: false, message: e instanceof Error ? e.message : String(e) }, { key, ok: false });
      }
    }
    case "set_credit_cost": {
      const act = requireString(body, "credit_action", 40);
      const credits = Number(body.credits);
      if (!Number.isInteger(credits) || credits < 0) throw new HttpError(400, "invalid_input", "credits must be a non-negative integer");
      const { error } = await admin.from("sourcing_credit_costs").update({ credits, charge_on_failure: body.charge_on_failure === true }).eq("action", act);
      if (error) throw new HttpError(400, "update_failed", error.message);
      return done({ ok: true }, { act, credits });
    }
    case "adjust_credits": {
      const orgId = requireUuid(body, "organization_id");
      const kind = requireString(body, "kind", 20);
      const amount = Number(body.amount);
      if (!Number.isInteger(amount)) throw new HttpError(400, "invalid_input", "amount must be an integer");
      const { data, error } = await admin.rpc("ls_adjust_credits", {
        p_org: orgId, p_kind: kind, p_amount: amount, p_note: String(body.note ?? "Admin adjustment").slice(0, 300), p_actor: userId,
        p_idempotency_key: typeof body.idempotency_key === "string" ? body.idempotency_key : null,
      });
      if (error) throw new HttpError(400, "adjust_failed", error.message);
      await audit(orgId, userId, "admin.adjust_credits", undefined, { kind, amount });
      return json(req, data);
    }
    case "set_plan": {
      const orgId = requireUuid(body, "organization_id");
      const planKey = requireString(body, "plan_key", 40);
      const { data: plan } = await admin.from("sourcing_plans").select("*").eq("key", planKey).maybeSingle();
      if (!plan) throw new HttpError(404, "not_found", "Plan not found");
      const allocation = Number.isInteger(body.monthly_allocation) ? body.monthly_allocation as number : plan.monthly_credits;
      await admin.from("sourcing_credits").upsert({
        organization_id: orgId, plan_id: plan.id, monthly_allocation: allocation,
        custom_limits: (body.custom_limits as Record<string, unknown>) ?? {},
      }, { onConflict: "organization_id" });
      if (body.reset_balance === true) await admin.rpc("ls_adjust_credits", { p_org: orgId, p_kind: "allocation", p_amount: allocation, p_note: `Plan set to ${plan.name}`, p_actor: userId, p_idempotency_key: null });
      await audit(orgId, userId, "admin.set_plan", undefined, { planKey, allocation });
      return json(req, { ok: true });
    }
    case "update_plan": {
      const key = requireString(body, "plan_key", 40);
      const allowed = ["name", "monthly_credits", "max_users", "max_bulk_job_size", "features", "is_public"];
      const clean = Object.fromEntries(Object.entries((body.patch ?? {}) as Record<string, unknown>).filter(([k]) => allowed.includes(k)));
      const { error } = await admin.from("sourcing_plans").update(clean).eq("key", key);
      if (error) throw new HttpError(400, "update_failed", error.message);
      return done({ ok: true }, { key, fields: Object.keys(clean) });
    }
    case "set_country": {
      const iso2 = requireString(body, "iso2", 2).toUpperCase();
      const patch: Record<string, unknown> = {};
      if (typeof body.is_enabled === "boolean") patch.is_enabled = body.is_enabled;
      if (body.compliance && typeof body.compliance === "object") patch.compliance = body.compliance;
      const { error } = await admin.from("geographic_countries").update(patch).eq("iso2", iso2);
      if (error) throw new HttpError(400, "update_failed", error.message);
      return done({ ok: true }, { iso2, ...patch });
    }
    case "list_jobs": {
      const status = typeof body.status === "string" ? body.status : null;
      let q = admin.from("sourcing_jobs").select("id, organization_id, name, status, requested_quantity, created_count, failed_count, last_error, attempts, created_at, updated_at").order("updated_at", { ascending: false }).limit(200);
      if (status) q = q.eq("status", status);
      const { data } = await q;
      return json(req, { jobs: data });
    }
    case "audit_logs": {
      const { data } = await admin.from("sourcing_audit_logs").select("*").order("created_at", { ascending: false }).limit(Math.min(Number(body.limit) || 200, 1000));
      return json(req, { logs: data });
    }
    default:
      throw new HttpError(400, "invalid_action", `Unknown action ${action}`);
  }
}));
