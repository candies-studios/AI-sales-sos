import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Building2, MailCheck, PhoneCall, Target, Users, Wallet } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, NativeSelect, Spinner } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtNumber } from "@/lib/utils";
import { useLeadSourcing } from "../context";
import { useCredits } from "../hooks";
import { ErrorBanner, Notice, PageHeader } from "../components/shared";

interface Analytics {
  companies: number; contacts: number; by_country: Record<string, number>; by_city: { city: string; count: number }[];
  by_industry: { industry: string; count: number }[]; by_provider: Record<string, number>; verified_emails: number; verified_phones: number;
  high_fit: number; duplicate_pct: number; enrichment_success_pct: number; crm_transfer_pct: number; provider_cost: number;
  cost_per_prospect: number; cost_per_verified: number | null; campaigns: { id: string; name: string; companies: number; high_fit: number; in_crm: number }[];
}

export default function Overview() {
  const { orgId } = useLeadSourcing();
  const [days, setDays] = useState(30);
  const credits = useCredits();
  const q = useQuery({
    queryKey: ["ls", "analytics", orgId, days], enabled: !!orgId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("ls_sourcing_analytics", { p_org: orgId, p_from: new Date(Date.now() - days * 86400000).toISOString() });
      if (error) throw error;
      return data as Analytics;
    },
  });
  const a = q.data;
  const bal = credits.data ? credits.data.balance + credits.data.purchased_balance : null;

  return (
    <div>
      <PageHeader title="Lead Sourcing Overview" description="All numbers come straight from your prospect database."
        actions={<NativeSelect className="w-36" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last 12 months</option></NativeSelect>} />
      <ErrorBanner error={q.error} />
      {credits.data === null && <Notice tone="warning">No sourcing plan is active for this organisation yet. Ask your platform administrator to assign a plan.</Notice>}
      {bal != null && credits.data && bal <= credits.data.low_balance_threshold && <Notice tone="warning">Low credit balance ({bal}). <Link className="underline" to="../credits">View usage & credits</Link></Notice>}
      {q.isLoading ? <div className="p-10 text-center"><Spinner /></div> : a && (
        <>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Kpi icon={<Building2 />} label="Companies discovered" value={fmtNumber(a.companies)} />
            <Kpi icon={<Users />} label="Decision-makers" value={fmtNumber(a.contacts)} />
            <Kpi icon={<Target />} label="High-fit prospects" value={fmtNumber(a.high_fit)} />
            <Kpi icon={<MailCheck />} label="Verified emails" value={fmtNumber(a.verified_emails)} />
            <Kpi icon={<PhoneCall />} label="Verified phones" value={fmtNumber(a.verified_phones)} hint="Requires a phone-verification provider" />
            <Kpi icon={<Wallet />} label="Credit balance" value={fmtNumber(bal)} />
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Kpi label="Duplicate rate" value={`${a.duplicate_pct}%`} />
            <Kpi label="Enrichment success" value={`${a.enrichment_success_pct}%`} />
            <Kpi label="CRM transfer rate" value={`${a.crm_transfer_pct}%`} />
            <Kpi label="Cost / discovered prospect" value={`$${Number(a.cost_per_prospect).toFixed(3)}`} />
            <Kpi label="Cost / verified prospect" value={a.cost_per_verified == null ? "—" : `$${Number(a.cost_per_verified).toFixed(3)}`} />
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <Bars title="By country" rows={Object.entries(a.by_country).map(([k, v]) => ({ label: k, value: v }))} />
            <Bars title="Top cities" rows={a.by_city.map((c) => ({ label: c.city, value: c.count }))} />
            <Bars title="Top industries" rows={a.by_industry.map((c) => ({ label: c.industry, value: c.count }))} />
            <Bars title="By provider" rows={Object.entries(a.by_provider).map(([k, v]) => ({ label: k, value: v }))} />
            <Card className="lg:col-span-2">
              <CardHeader><CardTitle>Campaign performance</CardTitle></CardHeader>
              <CardContent>
                {!a.campaigns.length ? <p className="text-sm text-muted-foreground">No campaigns yet.</p> : (
                  <table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1">Campaign</th><th>Companies</th><th>High fit</th><th>In CRM</th></tr></thead>
                    <tbody>{a.campaigns.map((c) => <tr key={c.id} className="border-t"><td className="py-1.5">{c.name}</td><td className="tabular-nums">{c.companies}</td><td className="tabular-nums">{c.high_fit}</td><td className="tabular-nums">{c.in_crm}</td></tr>)}</tbody></table>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function Kpi({ icon, label, value, hint }: { icon?: React.ReactNode; label: string; value: string; hint?: string }) {
  return (
    <Card className="p-3" title={hint}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">{icon && <span className="[&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>}{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
    </Card>
  );
}

function Bars({ title, rows }: { title: string; rows: { label: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="space-y-1.5">
        {!rows.length ? <p className="text-sm text-muted-foreground">No data yet.</p> : rows.slice(0, 10).map((r) => (
          <div key={r.label} className="grid grid-cols-[110px_1fr_40px] items-center gap-2 text-xs">
            <span className="truncate" title={r.label}>{r.label}</span>
            <div className="h-2 rounded bg-muted"><div className="h-full rounded bg-primary" style={{ width: `${(r.value / max) * 100}%` }} /></div>
            <span className="text-right tabular-nums">{fmtNumber(r.value)}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
