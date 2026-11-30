import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Input, Label, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate, newIdempotencyKey } from "@/lib/utils";
import { api } from "../api";
import { useLeadSourcing } from "../context";
import { AiLabel, EmptyState, Notice, PageHeader, errMsg, useToast } from "../components/shared";

export default function Enrichment() {
  const { orgId } = useLeadSourcing();
  const [service, setService] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();

  const pending = useQuery({
    queryKey: ["ls", "enrich-pending", orgId], enabled: !!orgId,
    queryFn: async () => {
      const { data: done } = await supabase.from("prospect_enrichment").select("company_id").eq("organization_id", orgId!).eq("status", "completed");
      const doneIds = new Set((done ?? []).map((d) => d.company_id));
      const { data } = await supabase.from("prospect_companies").select("id, name, industry, city, country_iso2, discovery_date").eq("organization_id", orgId!).is("archived_at", null).order("discovery_date", { ascending: false }).limit(300);
      return (data ?? []).filter((c) => !doneIds.has(c.id));
    },
  });
  const recent = useQuery({
    queryKey: ["ls", "enrich-recent", orgId], enabled: !!orgId,
    queryFn: async () => {
      const { data } = await supabase.from("prospect_enrichment").select("id, company_id, status, error, model, created_at, ai_insights, prospect_companies(name)").eq("organization_id", orgId!).order("created_at", { ascending: false }).limit(30);
      return data ?? [];
    },
  });

  const run = async () => {
    setBusy(true);
    try {
      const ids = [...sel];
      let ok = 0;
      for (let i = 0; i < ids.length; i += 25) {
        const r = await api.enrich(ids.slice(i, i + 25), service || undefined, newIdempotencyKey("enrich"));
        ok += r.results.filter((x) => x.ok).length;
      }
      toast({ title: `Enriched ${ok} of ${ids.length} companies`, tone: ok === ids.length ? "success" : "error" });
      setSel(new Set());
      qc.invalidateQueries({ queryKey: ["ls"] });
    } catch (e) { toast({ title: "Enrichment failed", body: errMsg(e), tone: "error" }); } finally { setBusy(false); }
  };

  return (
    <div>
      <PageHeader title="AI Enrichment" description="Claude analyses the sourced company data to produce a summary, classification, likely requirements, recommended contacts and a suggested approach." />
      <Notice>AI output is always labelled as a hypothesis and stored separately from sourced facts. It never fills in contact details, registration numbers or headcount.</Notice>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Not yet enriched ({pending.data?.length ?? 0})</CardTitle></CardHeader>
          <CardContent>
            <div className="mb-3 flex gap-2">
              <div className="flex-1"><Label>What do you sell? (improves relevance)</Label><Input value={service} onChange={(e) => setService(e.target.value)} placeholder="e.g. ERP implementation for manufacturers" /></div>
              <Button className="self-end" onClick={run} disabled={!sel.size || busy}>{busy ? <Spinner /> : <Sparkles className="h-4 w-4" />}Enrich {sel.size || ""}</Button>
            </div>
            {!pending.data?.length ? <EmptyState title="Everything is enriched" /> : (
              <div className="max-h-[480px] overflow-auto"><Table>
                <TableHeader><TableRow><TableHead className="w-8"><Checkbox checked={sel.size === pending.data.length} onCheckedChange={(v) => setSel(v ? new Set(pending.data!.map((c) => c.id)) : new Set())} /></TableHead><TableHead>Company</TableHead><TableHead>Location</TableHead></TableRow></TableHeader>
                <TableBody>{pending.data.map((c) => (
                  <TableRow key={c.id}><TableCell><Checkbox checked={sel.has(c.id)} onCheckedChange={() => setSel((s) => { const n = new Set(s); n.has(c.id) ? n.delete(c.id) : n.add(c.id); return n; })} /></TableCell>
                    <TableCell><Link to={`../company/${c.id}`} className="hover:underline">{c.name}</Link><div className="text-xs text-muted-foreground">{c.industry}</div></TableCell>
                    <TableCell className="text-xs">{[c.city, c.country_iso2].filter(Boolean).join(", ")}</TableCell></TableRow>
                ))}</TableBody>
              </Table></div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2">Recent research <AiLabel /></CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {recent.data?.map((r) => {
              const ai = r.ai_insights as { company_summary?: string; relevance?: { fit?: string } };
              const company = (r.prospect_companies as unknown as { name: string } | null)?.name;
              return (
                <div key={r.id} className="rounded-md border p-2 text-sm">
                  <div className="flex justify-between"><Link to={`../company/${r.company_id}`} className="font-medium hover:underline">{company}</Link><span className="text-xs text-muted-foreground">{fmtDate(r.created_at)}</span></div>
                  {r.status === "failed" ? <p className="text-xs text-red-600">Failed: {r.error}</p> : <><p className="mt-1 line-clamp-3 text-xs text-muted-foreground">{ai.company_summary}</p><p className="mt-1 text-xs">Fit: {ai.relevance?.fit ?? "—"}</p></>}
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
