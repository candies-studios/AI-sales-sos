import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, Trash2 } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, NativeSelect, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate, fmtNumber, newIdempotencyKey } from "@/lib/utils";
import { normalizePhone } from "@shared/normalize.ts";
import { api } from "../api";
import { useLeadSourcing } from "../context";
import { Notice, PageHeader, VerificationBadge, errMsg, useToast } from "../components/shared";

const STATUSES = ["verified", "valid_format", "unverified", "invalid", "unknown"] as const;

export default function Verification() {
  const { orgId, userId, role } = useLeadSourcing();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [sup, setSup] = useState({ channel: "email", value: "", reason: "opt_out" });

  const stats = useQuery({
    queryKey: ["ls", "verify-stats", orgId], enabled: !!orgId,
    queryFn: async () => {
      const out: Record<string, { email: number; phone: number }> = {};
      for (const s of STATUSES) {
        const [e, p] = await Promise.all([
          supabase.from("prospect_contacts").select("id", { count: "exact", head: true }).eq("organization_id", orgId!).not("email", "is", null).eq("email_status", s),
          supabase.from("prospect_contacts").select("id", { count: "exact", head: true }).eq("organization_id", orgId!).not("phone_e164", "is", null).eq("phone_status", s),
        ]);
        out[s] = { email: e.count ?? 0, phone: p.count ?? 0 };
      }
      const { data: recent } = await supabase.from("prospect_verifications").select("channel, value, status, provider_key, checked_at").eq("organization_id", orgId!).order("checked_at", { ascending: false }).limit(25);
      return { out, recent: recent ?? [] };
    },
  });
  const suppression = useQuery({
    queryKey: ["ls", "suppression", orgId], enabled: !!orgId,
    queryFn: async () => (await supabase.from("suppression_list").select("*").eq("organization_id", orgId!).order("created_at", { ascending: false }).limit(500)).data ?? [],
  });

  const verifyUnverified = async (channel: "email" | "phone") => {
    setBusy(true);
    try {
      const col = channel === "email" ? "email" : "phone_e164";
      const { data } = await supabase.from("prospect_contacts").select("id").eq("organization_id", orgId!).not(col, "is", null).eq(`${channel}_status`, "unverified").limit(200);
      if (!data?.length) { toast({ title: "Nothing to verify", tone: "info" }); return; }
      await api.verify({ contact_ids: data.map((d) => d.id), channels: [channel], use_provider: channel === "email", idempotency_key: newIdempotencyKey("verify") });
      toast({ title: `Checked ${data.length} ${channel === "email" ? "emails" : "phone numbers"}`, tone: "success" });
      qc.invalidateQueries({ queryKey: ["ls"] });
    } catch (e) { toast({ title: "Verification failed", body: errMsg(e), tone: "error" }); } finally { setBusy(false); }
  };

  const addSuppression = async () => {
    let value = sup.value.trim().toLowerCase();
    if (sup.channel !== "email" && !value.startsWith("@")) {
      const p = normalizePhone(sup.value, "IN");
      if (!p.e164) return toast({ title: "Invalid phone number", body: p.reason, tone: "error" });
      value = p.e164;
    }
    const { error } = await supabase.from("suppression_list").insert({ organization_id: orgId, channel: sup.channel, value, reason: sup.reason, source: "manual", created_by: userId });
    if (error) return toast({ title: "Could not add", body: error.message, tone: "error" });
    setSup({ ...sup, value: "" });
    qc.invalidateQueries({ queryKey: ["ls", "suppression"] });
  };

  return (
    <div>
      <PageHeader title="Verification & Compliance" description="Email and phone checks, suppression list and opt-outs." />
      <Notice><strong>Valid format</strong> means syntax/DNS (email) or numbering-plan (phone) checks passed — it is not proof the address or number is active. Only a provider-confirmed result is shown as <strong>Verified</strong>.</Notice>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Contact verification status</CardTitle></CardHeader>
          <CardContent>
            <Table><TableHeader><TableRow><TableHead>Status</TableHead><TableHead>Emails</TableHead><TableHead>Phones</TableHead></TableRow></TableHeader>
              <TableBody>{STATUSES.map((s) => <TableRow key={s}><TableCell><VerificationBadge status={s} /></TableCell><TableCell className="tabular-nums">{fmtNumber(stats.data?.out[s]?.email)}</TableCell><TableCell className="tabular-nums">{fmtNumber(stats.data?.out[s]?.phone)}</TableCell></TableRow>)}</TableBody></Table>
            <div className="mt-3 flex gap-2">
              <Button size="sm" onClick={() => verifyUnverified("email")} disabled={busy}>{busy ? <Spinner /> : <ShieldCheck className="h-4 w-4" />}Verify unverified emails</Button>
              <Button size="sm" variant="outline" onClick={() => verifyUnverified("phone")} disabled={busy}>Check phone formats</Button>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Recent checks</CardTitle></CardHeader>
          <CardContent className="max-h-80 space-y-1 overflow-auto text-xs">
            {stats.data?.recent.map((r, i) => <div key={i} className="flex items-center justify-between gap-2 border-b py-1"><span className="truncate">{r.channel}: {r.value}</span><span className="flex items-center gap-2"><VerificationBadge status={r.status} /><span className="text-muted-foreground">{r.provider_key ?? "local"} · {fmtDate(r.checked_at)}</span></span></div>)}
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>Suppression list (do-not-contact)</CardTitle></CardHeader>
          <CardContent>
            <div className="mb-3 grid gap-2 sm:grid-cols-[120px_1fr_160px_auto]">
              <div><Label>Channel</Label><NativeSelect value={sup.channel} onChange={(e) => setSup({ ...sup, channel: e.target.value })}><option value="email">Email</option><option value="phone">Phone / SMS</option><option value="whatsapp">WhatsApp</option><option value="all">All channels</option></NativeSelect></div>
              <div><Label>Email, @domain or phone</Label><Input value={sup.value} onChange={(e) => setSup({ ...sup, value: e.target.value })} placeholder="name@company.com, @company.com or +91…" /></div>
              <div><Label>Reason</Label><NativeSelect value={sup.reason} onChange={(e) => setSup({ ...sup, reason: e.target.value })}>{["opt_out", "unsubscribe", "bounce", "complaint", "legal_request", "manual", "dnc_registry"].map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</NativeSelect></div>
              <Button className="self-end" onClick={addSuppression} disabled={!sup.value.trim()}>Add</Button>
            </div>
            <Table><TableHeader><TableRow><TableHead>Value</TableHead><TableHead>Channel</TableHead><TableHead>Reason</TableHead><TableHead>Added</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>{suppression.data?.map((s) => (
                <TableRow key={s.id}><TableCell>{s.value}</TableCell><TableCell>{s.channel}</TableCell><TableCell>{s.reason}</TableCell><TableCell className="text-xs">{fmtDate(s.created_at)}</TableCell>
                  <TableCell className="text-right">{["owner", "admin"].includes(role ?? "") && <Button size="icon" variant="ghost" aria-label="Remove" onClick={async () => { if (confirm("Remove from suppression list? This person could be contacted again.")) { await supabase.from("suppression_list").delete().eq("id", s.id); qc.invalidateQueries({ queryKey: ["ls", "suppression"] }); } }}><Trash2 className="h-4 w-4" /></Button>}</TableCell></TableRow>
              ))}</TableBody></Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
