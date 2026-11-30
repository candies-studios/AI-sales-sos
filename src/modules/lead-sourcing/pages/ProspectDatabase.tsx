import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Download, Search, Sparkles, Trash2, Upload, UserPlus } from "lucide-react";
import { Button, Card, Checkbox, Dialog, Input, Label, NativeSelect, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate, newIdempotencyKey } from "@/lib/utils";
import { formatPhoneDisplay } from "@shared/normalize.ts";
import { api } from "../api";
import { useLeadSourcing } from "../context";
import { useCampaigns } from "../hooks";
import { downloadCsv } from "../export";
import { ImportDialog } from "../components/ImportDialog";
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, ScoreBadge, SourceLabel, VerificationBadge, errMsg, useToast } from "../components/shared";

interface Row {
  id: string; company_id: string; contact_id: string | null; company_name: string; contact_name: string | null; designation: string | null;
  industry: string | null; country_iso2: string | null; state: string | null; city: string | null; website: string | null; email: string | null;
  email_status: string | null; phone: string | null; phone_status: string | null; score: number | null; score_category: string | null;
  source_provider: string | null; discovery_date: string; assigned_to: string | null; crm_transferred_at: string | null;
}
interface Filters { q: string; country: string; city: string; industry: string; category: string; email: string; crm: string; campaign: string }
const EMPTY: Filters = { q: "", country: "", city: "", industry: "", category: "", email: "", crm: "", campaign: "" };
const PAGE = 50;
const VIEWS_KEY = "ls.savedViews";

function loadViews(): Record<string, Filters> {
  try { return JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "{}"); } catch { return {}; }
}

export default function ProspectDatabase() {
  const { orgId, userId, role } = useLeadSourcing();
  const [params] = useSearchParams();
  const [f, setF] = useState<Filters>({ ...EMPTY, campaign: params.get("campaign") ?? "" });
  const [sort, setSort] = useState<{ col: keyof Row; asc: boolean }>({ col: "discovery_date", asc: false });
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [importOpen, setImportOpen] = useState(false);
  const [crmOpen, setCrmOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | "archive" | "delete">(null);
  const [busy, setBusy] = useState(false);
  const [views, setViews] = useState(loadViews);
  const { data: campaigns } = useCampaigns();
  const toast = useToast();
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: ["ls", "prospects", orgId, f, sort, page], enabled: !!orgId, placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase.from("prospects").select("*", { count: "exact" }).eq("organization_id", orgId!);
      if (f.q) q = q.or(`company_name.ilike.%${f.q.replace(/[,()]/g, " ")}%,contact_name.ilike.%${f.q.replace(/[,()]/g, " ")}%,domain.ilike.%${f.q.replace(/[,()]/g, " ")}%`);
      if (f.country) q = q.eq("country_iso2", f.country);
      if (f.city) q = q.ilike("city", `%${f.city}%`);
      if (f.industry) q = q.ilike("industry", `%${f.industry}%`);
      if (f.category) q = q.eq("score_category", f.category);
      if (f.email === "has") q = q.not("email", "is", null);
      if (f.email) { if (f.email !== "has") q = q.eq("email_status", f.email); }
      if (f.crm === "yes") q = q.not("crm_transferred_at", "is", null);
      if (f.crm === "no") q = q.is("crm_transferred_at", null);
      if (f.campaign) q = q.eq("campaign_id", f.campaign);
      const { data, error, count } = await q.order(sort.col, { ascending: sort.asc, nullsFirst: false }).range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) throw error;
      return { rows: data as Row[], count: count ?? 0 };
    },
  });
  const rows = useMemo(() => query.data?.rows ?? [], [query.data]);
  const selectedRows = rows.filter((r) => sel.has(r.id));
  const companyIds = [...new Set(selectedRows.map((r) => r.company_id))];
  const set = (k: keyof Filters, v: string) => { setF({ ...f, [k]: v }); setPage(0); };
  const refresh = () => { qc.invalidateQueries({ queryKey: ["ls", "prospects"] }); setSel(new Set()); };
  const header = (label: string, col: keyof Row) => (
    <TableHead><button className="hover:text-foreground" onClick={() => setSort({ col, asc: sort.col === col ? !sort.asc : false })}>{label}{sort.col === col ? (sort.asc ? " ↑" : " ↓") : ""}</button></TableHead>
  );

  const bulk = async (name: string, fn: () => Promise<string>) => {
    setBusy(true);
    try { toast({ title: await fn(), tone: "success" }); refresh(); } catch (e) { toast({ title: `${name} failed`, body: errMsg(e), tone: "error" }); } finally { setBusy(false); }
  };

  return (
    <div>
      <PageHeader title="Prospect Database" description="Every saved company and decision-maker, with source attribution, verification status and transparent scores."
        actions={<>
          <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}><Upload className="h-4 w-4" />Import CSV / Excel</Button>
          <Button variant="outline" size="sm" onClick={() => downloadCsv(`prospects-${new Date().toISOString().slice(0, 10)}`, (selectedRows.length ? selectedRows : rows).map(({ id: _i, company_id: _c, contact_id: _ct, ...r }) => r))}><Download className="h-4 w-4" />Export</Button>
        </>} />

      <Card className="mb-4 p-3">
        <div className="grid gap-2 md:grid-cols-4 lg:grid-cols-8">
          <div className="relative md:col-span-2"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="pl-8" placeholder="Company, person or domain" value={f.q} onChange={(e) => set("q", e.target.value)} /></div>
          <Input placeholder="Country (IN)" maxLength={2} value={f.country} onChange={(e) => set("country", e.target.value.toUpperCase())} />
          <Input placeholder="City" value={f.city} onChange={(e) => set("city", e.target.value)} />
          <Input placeholder="Industry" value={f.industry} onChange={(e) => set("industry", e.target.value)} />
          <NativeSelect value={f.category} onChange={(e) => set("category", e.target.value)}><option value="">Any score</option><option value="high_fit">High Fit</option><option value="good_fit">Good Fit</option><option value="moderate_fit">Moderate</option><option value="low_fit">Low Fit</option></NativeSelect>
          <NativeSelect value={f.email} onChange={(e) => set("email", e.target.value)}><option value="">Any email</option><option value="has">Has email</option><option value="verified">Verified</option><option value="valid_format">Valid format</option><option value="unverified">Unverified</option><option value="invalid">Invalid</option></NativeSelect>
          <NativeSelect value={f.campaign} onChange={(e) => set("campaign", e.target.value)}><option value="">All campaigns</option>{campaigns?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Saved views:</span>
          {Object.keys(views).map((v) => <Button key={v} size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => { setF(views[v]); setPage(0); }}>{v}</Button>)}
          <Button size="sm" variant="link" className="h-6 px-1 text-xs" onClick={() => {
            const name = prompt("Name this view"); if (!name) return;
            const next = { ...views, [name]: f }; setViews(next);
            try { localStorage.setItem(VIEWS_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
          }}>Save current view</Button>
          {JSON.stringify(f) !== JSON.stringify(EMPTY) && <Button size="sm" variant="link" className="h-6 px-1 text-xs" onClick={() => setF(EMPTY)}>Clear filters</Button>}
        </div>
      </Card>

      {sel.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-sm">
          <span className="px-1">{sel.size} selected</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => bulk("Enrichment", async () => { const r = await api.enrich(companyIds.slice(0, 25), undefined, newIdempotencyKey("enrich")); return `Enriched ${r.results.filter((x) => x.ok).length} of ${r.results.length}`; })}><Sparkles className="h-4 w-4" />Enrich</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => bulk("Verification", async () => { await api.verify({ contact_ids: selectedRows.map((r) => r.contact_id).filter(Boolean) as string[], company_ids: selectedRows.filter((r) => !r.contact_id).map((r) => r.company_id), channels: ["email", "phone"], use_provider: true, idempotency_key: newIdempotencyKey("verify") }); return "Verification complete"; })}>Verify</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setCrmOpen(true)}>Add to CRM</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => bulk("Assign", async () => {
            await supabase.from("prospect_companies").update({ assigned_to: userId }).in("id", companyIds);
            const cts = selectedRows.map((r) => r.contact_id).filter(Boolean) as string[];
            if (cts.length) await supabase.from("prospect_contacts").update({ assigned_to: userId }).in("id", cts);
            return "Assigned to you";
          })}><UserPlus className="h-4 w-4" />Assign to me</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => bulk("Tagging", async () => {
            const name = prompt("Tag name"); if (!name) return "No tag added";
            const { data: tag, error } = await supabase.from("prospect_tags").upsert({ organization_id: orgId, name }, { onConflict: "organization_id,name" }).select("id").single();
            if (error) throw error;
            await supabase.from("prospect_tag_links").insert(companyIds.map((c) => ({ organization_id: orgId, tag_id: tag.id, company_id: c })));
            return `Tagged ${companyIds.length} companies`;
          })}>Add tag</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm("archive")}><Archive className="h-4 w-4" />Archive</Button>
          {["owner", "admin"].includes(role ?? "") && <Button size="sm" variant="destructive" disabled={busy} onClick={() => setConfirm("delete")}><Trash2 className="h-4 w-4" />Delete</Button>}
          {busy && <Spinner />}
        </div>
      )}

      <ErrorBanner error={query.error} />
      {!query.isLoading && !rows.length ? (
        <EmptyState title="No prospects yet" body="Run a company search, start a bulk sourcing job, or import a CSV/Excel file." action={<Link to="../companies"><Button>Find companies</Button></Link>} />
      ) : (
        <Card>
          <Table>
            <TableHeader><TableRow>
              <TableHead className="w-8"><Checkbox aria-label="Select page" checked={rows.length > 0 && rows.every((r) => sel.has(r.id))} onCheckedChange={(v) => setSel(v ? new Set(rows.map((r) => r.id)) : new Set())} /></TableHead>
              {header("Company", "company_name")}{header("Contact", "contact_name")}{header("Industry", "industry")}{header("Location", "city")}
              <TableHead>Email</TableHead><TableHead>Phone</TableHead>{header("Score", "score")}<TableHead>Source</TableHead>{header("Discovered", "discovery_date")}<TableHead>CRM</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {query.isLoading && <TableRow><TableCell colSpan={11} className="py-10 text-center"><Spinner /></TableCell></TableRow>}
              {rows.map((r) => (
                <TableRow key={r.id} data-state={sel.has(r.id) ? "selected" : undefined}>
                  <TableCell><Checkbox aria-label="Select" checked={sel.has(r.id)} onCheckedChange={() => setSel((s) => { const n = new Set(s); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n; })} /></TableCell>
                  <TableCell><Link to={`../company/${r.company_id}`} className="font-medium hover:underline">{r.company_name}</Link><div className="text-xs text-muted-foreground">{r.website?.replace(/^https?:\/\//, "")}</div></TableCell>
                  <TableCell>{r.contact_name ?? <span className="text-xs text-muted-foreground">—</span>}<div className="text-xs text-muted-foreground">{r.designation}</div></TableCell>
                  <TableCell className="text-xs">{r.industry ?? "—"}</TableCell>
                  <TableCell className="text-xs">{[r.city, r.state, r.country_iso2].filter(Boolean).join(", ")}</TableCell>
                  <TableCell className="text-xs">{r.email ? <div className="space-y-0.5"><div>{r.email}</div><VerificationBadge status={r.email_status} /></div> : "—"}</TableCell>
                  <TableCell className="text-xs">{r.phone ? <div className="space-y-0.5"><div>{formatPhoneDisplay(r.phone)}</div><VerificationBadge status={r.phone_status} /></div> : "—"}</TableCell>
                  <TableCell><ScoreBadge score={r.score} category={r.score_category} /></TableCell>
                  <TableCell><SourceLabel source={r.source_provider} /></TableCell>
                  <TableCell className="text-xs">{fmtDate(r.discovery_date)}</TableCell>
                  <TableCell className="text-xs">{r.crm_transferred_at ? "✓" : ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between border-t p-3 text-sm">
            <span className="text-muted-foreground">{query.data?.count ?? 0} records</span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button size="sm" variant="outline" disabled={(page + 1) * PAGE >= (query.data?.count ?? 0)} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          </div>
        </Card>
      )}

      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <CrmDialog open={crmOpen} onOpenChange={setCrmOpen} items={selectedRows.map((r) => ({ company_id: r.company_id, contact_id: r.contact_id }))} onDone={refresh} />
      <ConfirmDialog open={!!confirm} onOpenChange={() => setConfirm(null)} destructive={confirm === "delete"} busy={busy}
        title={confirm === "delete" ? `Delete ${companyIds.length} companies permanently?` : `Archive ${companyIds.length} companies?`}
        body={confirm === "delete" ? "This permanently removes the companies, their contacts, scores and enrichment. CRM records already created are not affected. This cannot be undone." : "Archived prospects are hidden from lists and searches but kept for audit purposes."}
        confirmLabel={confirm === "delete" ? "Delete permanently" : "Archive"}
        onConfirm={() => { const a = confirm; setConfirm(null); bulk(a === "delete" ? "Delete" : "Archive", async () => {
          const q = a === "delete" ? supabase.from("prospect_companies").delete().in("id", companyIds) : supabase.from("prospect_companies").update({ archived_at: new Date().toISOString() }).in("id", companyIds);
          const { error } = await q; if (error) throw error; return a === "delete" ? "Deleted" : "Archived";
        }); }} />
    </div>
  );
}

function CrmDialog({ open, onOpenChange, items, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; items: { company_id: string; contact_id: string | null }[]; onDone: () => void }) {
  const [pipeline, setPipeline] = useState(""); const [stage, setStage] = useState(""); const [tags, setTags] = useState("");
  const [followTitle, setFollowTitle] = useState(""); const [followDate, setFollowDate] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null);
  const toast = useToast();
  const go = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.crmTransfer({
        items, pipeline_id: pipeline || undefined, stage_id: stage || undefined, tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
        follow_up: followTitle && followDate ? { title: followTitle, due_at: new Date(followDate).toISOString() } : undefined,
      });
      toast({ title: `${r.transferred} added to CRM`, body: `${r.already_in_crm} already in CRM · ${r.failed} failed`, tone: r.failed ? "error" : "success" });
      onDone(); onOpenChange(false);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Add ${items.length} prospects to CRM`} description="Duplicates already in your CRM (same email or phone) are linked, not re-created. Source attribution is preserved."
      footer={<Button onClick={go} disabled={busy}>{busy && <Spinner />}Transfer</Button>}>
      <ErrorBanner error={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label>Pipeline ID</Label><Input value={pipeline} onChange={(e) => setPipeline(e.target.value)} placeholder="From your CRM" /></div>
        <div><Label>Stage ID</Label><Input value={stage} onChange={(e) => setStage(e.target.value)} /></div>
        <div className="sm:col-span-2"><Label>Tags (comma separated)</Label><Input value={tags} onChange={(e) => setTags(e.target.value)} /></div>
        <div><Label>Follow-up task</Label><Input value={followTitle} onChange={(e) => setFollowTitle(e.target.value)} placeholder="Intro call" /></div>
        <div><Label>Due</Label><Input type="datetime-local" value={followDate} onChange={(e) => setFollowDate(e.target.value)} /></div>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">Tip: replace the ID fields with your CRM's pipeline/stage pickers when embedding this module.</p>
    </Dialog>
  );
}
