import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate, fmtNumber } from "@/lib/utils";
import { useLeadSourcing } from "../context";
import { useCredits } from "../hooks";
import { downloadCsv } from "../export";
import { Notice, PageHeader } from "../components/shared";
import { Button } from "@/components/ui";

export default function Credits() {
  const { orgId } = useLeadSourcing();
  const credits = useCredits();
  const costs = useQuery({ queryKey: ["ls", "costs"], queryFn: async () => (await supabase.from("sourcing_credit_costs").select("*").order("action")).data ?? [] });
  const plans = useQuery({ queryKey: ["ls", "plans"], queryFn: async () => (await supabase.from("sourcing_plans").select("*").eq("is_public", true).order("sort_order")).data ?? [] });
  const ledger = useQuery({
    queryKey: ["ls", "ledger", orgId], enabled: !!orgId,
    queryFn: async () => (await supabase.from("sourcing_credit_transactions").select("kind, action, quantity, amount, balance_after, note, created_at").eq("organization_id", orgId!).order("created_at", { ascending: false }).limit(200)).data ?? [],
  });
  const c = credits.data;
  const total = c ? c.balance + c.purchased_balance : 0;

  return (
    <div>
      <PageHeader title="Usage & Credits" description="Every credit movement is recorded in an append-only ledger. Failed operations and duplicates are refunded automatically." />
      {!c ? <Notice tone="warning">No sourcing plan is active. Contact your administrator to enable Lead Sourcing.</Notice> : (
        <div className="grid gap-3 sm:grid-cols-4">
          <Card className="p-3"><p className="text-xs text-muted-foreground">Available credits</p><p className="text-2xl font-semibold tabular-nums">{fmtNumber(total)}</p></Card>
          <Card className="p-3"><p className="text-xs text-muted-foreground">Monthly allocation</p><p className="text-2xl font-semibold tabular-nums">{fmtNumber(c.monthly_allocation)}</p><p className="text-xs text-muted-foreground">resets {fmtDate(c.period_end)}</p></Card>
          <Card className="p-3"><p className="text-xs text-muted-foreground">Purchased (no expiry)</p><p className="text-2xl font-semibold tabular-nums">{fmtNumber(c.purchased_balance)}</p></Card>
          <Card className="p-3"><p className="text-xs text-muted-foreground">Plan</p><p className="text-2xl font-semibold">{c.sourcing_plans?.name ?? "Custom"}</p></Card>
        </div>
      )}
      {c && total <= c.low_balance_threshold && <div className="mt-3"><Notice tone="warning">Your balance is low. Purchase credits or upgrade your plan through your AI SalesOS billing page.</Notice></div>}
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle>Credit costs</CardTitle></CardHeader>
          <CardContent><Table><TableBody>{costs.data?.map((x) => <TableRow key={x.action}><TableCell className="capitalize">{x.action.replace(/_/g, " ")}<div className="text-xs text-muted-foreground">{x.description}</div></TableCell><TableCell className="text-right tabular-nums">{x.credits}</TableCell></TableRow>)}</TableBody></Table></CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="flex items-center justify-between">Ledger<Button size="sm" variant="outline" onClick={() => downloadCsv("credit-ledger", ledger.data ?? [])}>Export</Button></CardTitle></CardHeader>
          <CardContent className="max-h-[420px] overflow-auto">
            <Table><TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead>Action</TableHead><TableHead className="text-right">Credits</TableHead><TableHead className="text-right">Balance</TableHead></TableRow></TableHeader>
              <TableBody>{ledger.data?.map((t, i) => <TableRow key={i}><TableCell className="text-xs">{fmtDate(t.created_at)}</TableCell><TableCell className="text-xs">{t.kind}</TableCell><TableCell className="text-xs">{t.action?.replace(/_/g, " ") ?? t.note}</TableCell><TableCell className={`text-right tabular-nums ${t.amount < 0 ? "text-red-600" : "text-emerald-700"}`}>{t.amount > 0 ? "+" : ""}{t.amount}</TableCell><TableCell className="text-right tabular-nums">{t.balance_after}</TableCell></TableRow>)}</TableBody></Table>
          </CardContent>
        </Card>
        <Card className="lg:col-span-3">
          <CardHeader><CardTitle>Plans</CardTitle></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-4">
            {plans.data?.map((p) => (
              <div key={p.id} className={`rounded-md border p-3 text-sm ${c?.sourcing_plans?.key === p.key ? "border-primary" : ""}`}>
                <p className="font-semibold">{p.name}</p>
                <p className="text-xs text-muted-foreground">{fmtNumber(p.monthly_credits)} credits / month · {p.max_users ?? "custom"} users</p>
                <ul className="mt-2 space-y-0.5 text-xs">{Object.entries(p.features as Record<string, unknown>).map(([k, v]) => <li key={k}>{v ? "✓" : "–"} {k.replace(/_/g, " ")}{typeof v === "string" ? `: ${v}` : ""}</li>)}<li>Bulk jobs up to {fmtNumber(p.max_bulk_job_size)}</li></ul>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
