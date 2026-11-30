// Platform super-admin console. All writes go through the ls-admin Edge Function (server-side authorisation + audit log).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Input, NativeSelect, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate, fmtNumber, newIdempotencyKey } from "@/lib/utils";
import { api } from "../api";
import { useLeadSourcing } from "../context";
import { ErrorBanner, Notice, PageHeader, errMsg, useToast } from "../components/shared";

type Tab = "overview" | "providers" | "orgs" | "costs" | "jobs" | "audit";

export default function AdminConsole() {
  const { isPlatformAdmin, loading } = useLeadSourcing();
  const [tab, setTab] = useState<Tab>("overview");
  if (loading) return <Spinner />;
  if (!isPlatformAdmin) return <Notice tone="warning">This area is restricted to platform administrators.</Notice>;
  return (
    <div>
      <PageHeader title="Super Admin" description="Platform-wide configuration for Lead Sourcing. Every change is written to the audit log." />
      <div className="mb-4"><Tabs value={tab} onChange={setTab} items={[{ value: "overview", label: "Overview" }, { value: "providers", label: "Providers" }, { value: "orgs", label: "Organisations" }, { value: "costs", label: "Credit costs & plans" }, { value: "jobs", label: "Jobs" }, { value: "audit", label: "Audit log" }]} /></div>
      {tab === "overview" && <AdminOverview />}
      {tab === "providers" && <Providers />}
      {tab === "orgs" && <Orgs />}
      {tab === "costs" && <Costs />}
      {tab === "jobs" && <AdminJobs />}
      {tab === "audit" && <Audit />}
    </div>
  );
}

function AdminOverview() {
  const q = useQuery({ queryKey: ["ls", "admin", "overview"], queryFn: () => api.admin<{ organizations: number; jobs_running: number; jobs_failed: number; provider_usage: Record<string, { requests: number; errors: number; cost: number; avg_latency: number }> }>("overview") });
  if (q.isLoading) return <Spinner />;
  const d = q.data;
  return (
    <>
      <ErrorBanner error={q.error} />
      {d && <>
        <div className="grid gap-3 sm:grid-cols-3">
          <Card className="p-3"><p className="text-xs text-muted-foreground">Organisations</p><p className="text-2xl font-semibold">{fmtNumber(d.organizations)}</p></Card>
          <Card className="p-3"><p className="text-xs text-muted-foreground">Jobs running / queued</p><p className="text-2xl font-semibold">{fmtNumber(d.jobs_running)}</p></Card>
          <Card className="p-3"><p className="text-xs text-muted-foreground">Failed jobs</p><p className="text-2xl font-semibold text-red-600">{fmtNumber(d.jobs_failed)}</p></Card>
        </div>
        <Card className="mt-4"><CardHeader><CardTitle>Provider usage this month</CardTitle></CardHeader><CardContent>
          <Table><TableHeader><TableRow><TableHead>Provider</TableHead><TableHead>Requests</TableHead><TableHead>Errors</TableHead><TableHead>Avg latency</TableHead><TableHead>API cost</TableHead></TableRow></TableHeader>
            <TableBody>{Object.entries(d.provider_usage).map(([k, u]) => <TableRow key={k}><TableCell>{k}</TableCell><TableCell>{fmtNumber(u.requests)}</TableCell><TableCell>{fmtNumber(u.errors)} ({u.requests ? Math.round((u.errors / u.requests) * 100) : 0}%)</TableCell><TableCell>{u.avg_latency} ms</TableCell><TableCell>${u.cost.toFixed(2)}</TableCell></TableRow>)}</TableBody></Table>
        </CardContent></Card>
      </>}
    </>
  );
}

function Providers() {
  const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ["ls", "admin", "providers"], queryFn: () => api.admin<{ providers: Record<string, any>[]; statuses: { key: string; has_credentials: boolean; waiting_for: string | null }[] }>("list_providers") });
  const update = async (key: string, patch: Record<string, unknown>) => {
    try { await api.admin("update_provider", { key, patch }); qc.invalidateQueries({ queryKey: ["ls", "admin", "providers"] }); } catch (e) { toast({ title: "Update failed", body: errMsg(e), tone: "error" }); }
  };
  const test = async (key: string) => {
    try { const r = await api.admin<{ ok: boolean; message: string }>("test_provider", { key }); toast({ title: r.ok ? "Connection OK" : "Connection failed", body: r.message, tone: r.ok ? "success" : "error" }); } catch (e) { toast({ title: "Test failed", body: errMsg(e), tone: "error" }); }
  };
  return (
    <Card><CardContent className="pt-4">
      <Notice>API keys are set as Edge Function secrets (<code>supabase secrets set APOLLO_API_KEY=…</code>), never through the browser.</Notice>
      <Table><TableHeader><TableRow><TableHead>Provider</TableHead><TableHead>Credentials</TableHead><TableHead>Active</TableHead><TableHead>Rate / min</TableHead><TableHead>Monthly quota</TableHead><TableHead>Cost / request</TableHead><TableHead>Priority</TableHead><TableHead>Store results</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>{q.data?.providers.map((p) => {
          const st = q.data!.statuses.find((s) => s.key === p.key);
          return (
            <TableRow key={p.key}>
              <TableCell><div className="font-medium">{p.name}</div><div className="max-w-xs text-[11px] text-muted-foreground">{p.terms_notes}</div></TableCell>
              <TableCell>{st?.has_credentials ? <Badge variant="success">set</Badge> : <Badge variant="warning">{p.secret_env_name}</Badge>}</TableCell>
              <TableCell><Checkbox checked={p.is_active} onCheckedChange={(v) => update(p.key, { is_active: v })} /></TableCell>
              <TableCell><Input className="h-8 w-20" type="number" defaultValue={p.rate_limit_per_minute} onBlur={(e) => update(p.key, { rate_limit_per_minute: Number(e.target.value) })} /></TableCell>
              <TableCell><Input className="h-8 w-24" type="number" defaultValue={p.monthly_request_quota ?? ""} onBlur={(e) => update(p.key, { monthly_request_quota: e.target.value ? Number(e.target.value) : null })} /></TableCell>
              <TableCell><Input className="h-8 w-24" type="number" step="0.001" defaultValue={p.cost_per_request} onBlur={(e) => update(p.key, { cost_per_request: Number(e.target.value) })} /></TableCell>
              <TableCell><Input className="h-8 w-16" type="number" defaultValue={p.priority} onBlur={(e) => update(p.key, { priority: Number(e.target.value) })} /></TableCell>
              <TableCell><Checkbox checked={p.config?.allow_content_storage !== false} onCheckedChange={(v) => { if (!v || confirm("Only enable storage if the provider's terms and your agreement allow it. Continue?")) update(p.key, { config: { ...p.config, allow_content_storage: v } }); }} /></TableCell>
              <TableCell>{p.secret_env_name && <Button size="sm" variant="outline" onClick={() => test(p.key)}>Test</Button>}</TableCell>
            </TableRow>
          );
        })}</TableBody></Table>
    </CardContent></Card>
  );
}

function Orgs() {
  const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ["ls", "admin", "orgs"], queryFn: () => api.admin<{ organizations: any[] }>("list_orgs") });
  const plans = useQuery({ queryKey: ["ls", "plans-all"], queryFn: async () => (await supabase.from("sourcing_plans").select("key, name, monthly_credits").order("sort_order")).data ?? [] });
  const run = async (fn: () => Promise<unknown>, msg: string) => { try { await fn(); toast({ title: msg, tone: "success" }); qc.invalidateQueries({ queryKey: ["ls", "admin", "orgs"] }); } catch (e) { toast({ title: "Failed", body: errMsg(e), tone: "error" }); } };
  return (
    <Card><CardContent className="pt-4">
      <Table><TableHeader><TableRow><TableHead>Organisation</TableHead><TableHead>Plan</TableHead><TableHead>Balance</TableHead><TableHead>Allocation</TableHead><TableHead>Adjust credits</TableHead></TableRow></TableHeader>
        <TableBody>{q.data?.organizations.map((o) => {
          const sc = Array.isArray(o.sourcing_credits) ? o.sourcing_credits[0] : o.sourcing_credits;
          return (
            <TableRow key={o.id}>
              <TableCell><div className="font-medium">{o.name}</div><div className="text-xs text-muted-foreground">{fmtDate(o.created_at)}</div></TableCell>
              <TableCell><NativeSelect className="h-8 w-36" value={sc?.sourcing_plans?.key ?? ""} onChange={(e) => e.target.value && run(() => api.admin("set_plan", { organization_id: o.id, plan_key: e.target.value, reset_balance: !sc }), "Plan updated")}><option value="">No plan</option>{plans.data?.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</NativeSelect></TableCell>
              <TableCell className="tabular-nums">{sc ? fmtNumber(sc.balance + sc.purchased_balance) : "—"}</TableCell>
              <TableCell className="tabular-nums">{sc ? fmtNumber(sc.monthly_allocation) : "—"}</TableCell>
              <TableCell><AdjustForm onSubmit={(kind, amount, note) => run(() => api.admin("adjust_credits", { organization_id: o.id, kind, amount, note, idempotency_key: newIdempotencyKey("adj") }), "Credits adjusted")} /></TableCell>
            </TableRow>
          );
        })}</TableBody></Table>
    </CardContent></Card>
  );
}

function AdjustForm({ onSubmit }: { onSubmit: (kind: string, amount: number, note: string) => void }) {
  const [kind, setKind] = useState("purchase"); const [amount, setAmount] = useState(""); const [note, setNote] = useState("");
  return (
    <div className="flex gap-1">
      <NativeSelect className="h-8 w-28" value={kind} onChange={(e) => setKind(e.target.value)}><option value="purchase">Purchase</option><option value="adjustment">Adjust ±</option></NativeSelect>
      <Input className="h-8 w-20" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="±" />
      <Input className="h-8 w-32" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason" />
      <Button size="sm" disabled={!amount || !note} onClick={() => { onSubmit(kind, Number(amount), note); setAmount(""); setNote(""); }}>Apply</Button>
    </div>
  );
}

function Costs() {
  const qc = useQueryClient(); const toast = useToast();
  const costs = useQuery({ queryKey: ["ls", "costs"], queryFn: async () => (await supabase.from("sourcing_credit_costs").select("*").order("action")).data ?? [] });
  const plans = useQuery({ queryKey: ["ls", "plans-admin"], queryFn: async () => (await supabase.from("sourcing_plans").select("*").order("sort_order")).data ?? [] });
  const save = async (fn: () => Promise<unknown>) => { try { await fn(); qc.invalidateQueries({ queryKey: ["ls"] }); toast({ title: "Saved", tone: "success" }); } catch (e) { toast({ title: "Failed", body: errMsg(e), tone: "error" }); } };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card><CardHeader><CardTitle>Credit cost per action</CardTitle></CardHeader><CardContent>
        <Table><TableBody>{costs.data?.map((c) => <TableRow key={c.action}><TableCell className="capitalize">{c.action.replace(/_/g, " ")}</TableCell><TableCell><Input className="h-8 w-20" type="number" min={0} defaultValue={c.credits} onBlur={(e) => Number(e.target.value) !== c.credits && save(() => api.admin("set_credit_cost", { credit_action: c.action, credits: Number(e.target.value) }))} /></TableCell></TableRow>)}</TableBody></Table>
        <p className="mt-2 text-xs text-muted-foreground">Failed operations are refunded. Only enable charge-on-failure if your subscription terms disclose it.</p>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Plans</CardTitle></CardHeader><CardContent>
        <Table><TableHeader><TableRow><TableHead>Plan</TableHead><TableHead>Credits / mo</TableHead><TableHead>Users</TableHead><TableHead>Max bulk</TableHead></TableRow></TableHeader>
          <TableBody>{plans.data?.map((p) => <TableRow key={p.key}><TableCell>{p.name}</TableCell>
            <TableCell><Input className="h-8 w-24" type="number" defaultValue={p.monthly_credits} onBlur={(e) => save(() => api.admin("update_plan", { plan_key: p.key, patch: { monthly_credits: Number(e.target.value) } }))} /></TableCell>
            <TableCell><Input className="h-8 w-16" type="number" defaultValue={p.max_users ?? ""} onBlur={(e) => save(() => api.admin("update_plan", { plan_key: p.key, patch: { max_users: e.target.value ? Number(e.target.value) : null } }))} /></TableCell>
            <TableCell><Input className="h-8 w-24" type="number" defaultValue={p.max_bulk_job_size} onBlur={(e) => save(() => api.admin("update_plan", { plan_key: p.key, patch: { max_bulk_job_size: Number(e.target.value) } }))} /></TableCell></TableRow>)}</TableBody></Table>
      </CardContent></Card>
    </div>
  );
}

function AdminJobs() {
  const [status, setStatus] = useState("failed");
  const q = useQuery({ queryKey: ["ls", "admin", "jobs", status], queryFn: () => api.admin<{ jobs: any[] }>("list_jobs", { status: status || undefined }) });
  return (
    <Card><CardContent className="pt-4">
      <NativeSelect className="mb-3 w-48" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{["queued", "running", "paused", "failed", "completed", "cancelled"].map((s) => <option key={s}>{s}</option>)}</NativeSelect>
      <Table><TableHeader><TableRow><TableHead>Job</TableHead><TableHead>Org</TableHead><TableHead>Status</TableHead><TableHead>Progress</TableHead><TableHead>Attempts</TableHead><TableHead>Error</TableHead><TableHead>Updated</TableHead></TableRow></TableHeader>
        <TableBody>{q.data?.jobs.map((j) => <TableRow key={j.id}><TableCell>{j.name}</TableCell><TableCell className="font-mono text-[11px]">{j.organization_id.slice(0, 8)}</TableCell><TableCell>{j.status}</TableCell><TableCell>{j.created_count}/{j.requested_quantity}</TableCell><TableCell>{j.attempts}</TableCell><TableCell className="max-w-xs text-xs text-red-700">{j.last_error}</TableCell><TableCell className="text-xs">{fmtDate(j.updated_at)}</TableCell></TableRow>)}</TableBody></Table>
    </CardContent></Card>
  );
}

function Audit() {
  const q = useQuery({ queryKey: ["ls", "admin", "audit"], queryFn: () => api.admin<{ logs: any[] }>("audit_logs", { limit: 300 }) });
  return (
    <Card><CardContent className="pt-4">
      <Table><TableHeader><TableRow><TableHead>When</TableHead><TableHead>Action</TableHead><TableHead>Org</TableHead><TableHead>Actor</TableHead><TableHead>Details</TableHead></TableRow></TableHeader>
        <TableBody>{q.data?.logs.map((l) => <TableRow key={l.id}><TableCell className="whitespace-nowrap text-xs">{new Date(l.created_at).toLocaleString("en-IN")}</TableCell><TableCell className="text-xs">{l.action}</TableCell><TableCell className="font-mono text-[11px]">{l.organization_id?.slice(0, 8) ?? "platform"}</TableCell><TableCell className="font-mono text-[11px]">{l.actor_id?.slice(0, 8)}</TableCell><TableCell className="max-w-md truncate text-[11px] text-muted-foreground">{JSON.stringify(l.metadata)}</TableCell></TableRow>)}</TableBody></Table>
    </CardContent></Card>
  );
}
