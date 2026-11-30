import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Layers, RotateCcw, Save, Search } from "lucide-react";
import { Badge, Button, Card, Checkbox, Dialog, Input, Label, NativeSelect, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { formatPhoneDisplay } from "@shared/normalize.ts";
import { describeFilters } from "@shared/filters.ts";
import type { SearchFilters } from "@shared/types.ts";
import { newIdempotencyKey } from "@/lib/utils";
import { api, type SearchResponse, type SearchResult } from "../api";
import { useLeadSourcing } from "../context";
import { useCampaigns } from "../hooks";
import { downloadCsv } from "../export";
import { FilterPanel } from "../components/FilterPanel";
import { BulkJobDialog } from "../components/BulkJobDialog";
import { EmptyState, ErrorBanner, Notice, PageHeader, SourceLabel, VerificationBadge, WaitingProviders, errMsg, useToast } from "../components/shared";

const DEFAULT_FILTERS: SearchFilters = { locations: [{ country_iso2: "IN" }] };

export default function FindProspects({ mode = "company" }: { mode?: "company" | "contact" }) {
  const { orgId, userId } = useLeadSourcing();
  const [params] = useSearchParams();
  const [filters, setFilters] = useState<SearchFilters>(DEFAULT_FILTERS);
  const [resp, setResp] = useState<SearchResponse | null>(null);
  const [pages, setPages] = useState<{ search_id: string; results: SearchResult[] }[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveSearchOpen, setSaveSearchOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const savedId = params.get("saved");
  const toast = useToast();

  useEffect(() => {
    if (!savedId) return;
    supabase.from("saved_searches").select("filters").eq("id", savedId).maybeSingle().then(({ data }) => data && setFilters(data.filters as SearchFilters));
  }, [savedId]);

  const run = async (more = false) => {
    setLoading(true); setError(null);
    try {
      const r = await api.search({
        filters, search_type: mode, page_size: 25, idempotency_key: newIdempotencyKey("search"),
        cursors: more ? resp?.next_cursors : undefined, saved_search_id: savedId ?? undefined,
      });
      setResp(r);
      if (r.search_id) setPages((p) => (more ? [...p, { search_id: r.search_id!, results: r.results }] : [{ search_id: r.search_id!, results: r.results }]));
      else if (!more) setPages([]);
      if (!more) setSelected(new Set());
      if (r.errors?.length) toast({ title: "Some providers returned errors", body: r.errors.map((e) => `${e.provider}: ${e.message}`).join(" · "), tone: "error" });
    } catch (e) { setError(e); } finally { setLoading(false); }
  };

  const rows = pages.flatMap((p) => p.results.map((r) => ({ ...r, _key: `${p.search_id}:${r._index}`, _search: p.search_id })));
  const hasMore = resp && Object.values(resp.next_cursors ?? {}).some((c) => c != null);
  const toggle = (k: string) => setSelected((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const exportRows = () => downloadCsv(`prospect-search-${new Date().toISOString().slice(0, 10)}`, rows.filter((r) => !selected.size || selected.has(r._key)).map((r) => ({
    company: r.name ?? r.company_name, contact: r.full_name, designation: r.designation, industry: r.industry, city: r.city, state: r.state,
    country: r.country_iso2, website: r.website ?? r.company_domain, email: r.email ?? r.public_email, phone: r.phone_e164 ?? r.phone_raw, source: r.provider_key,
  })));

  return (
    <div>
      <PageHeader
        title={mode === "company" ? "Company Search" : "Decision Makers"}
        description={mode === "company" ? "Find companies by industry, location (state, city, PIN code, locality), size and keywords across your connected data providers." : "Find founders, directors and functional heads. Emails and phone numbers are revealed separately and only from authorised providers."}
        actions={<>
          <Button variant="outline" size="sm" onClick={() => setSaveSearchOpen(true)}><Save className="h-4 w-4" />Save search</Button>
          {mode === "company" && <Button variant="outline" size="sm" onClick={() => setBulkOpen(true)}><Layers className="h-4 w-4" />Bulk source</Button>}
          <Button variant="outline" size="sm" onClick={exportRows} disabled={!rows.length}><Download className="h-4 w-4" />Export</Button>
        </>}
      />
      <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
        <Card className="h-fit p-4 lg:sticky lg:top-4">
          <FilterPanel value={filters} onChange={setFilters} mode={mode} />
          <div className="mt-4 flex gap-2">
            <Button className="flex-1" onClick={() => run(false)} disabled={loading}>{loading ? <Spinner /> : <Search className="h-4 w-4" />}Run search</Button>
            <Button variant="outline" size="icon" aria-label="Reset filters" onClick={() => { setFilters(DEFAULT_FILTERS); setResp(null); setPages([]); }}><RotateCcw className="h-4 w-4" /></Button>
          </div>
        </Card>

        <div>
          <ErrorBanner error={error} />
          <WaitingProviders items={resp?.waiting_providers} />
          {resp?.message && <Notice tone="warning">{resp.message}</Notice>}
          {rows.some((r) => !r._storable) && <Notice>Some results come from a provider whose terms restrict storing its data. They are shown live; saving keeps only a reference and the name.</Notice>}

          {!rows.length ? (
            <EmptyState icon={<Search className="h-8 w-8" />} title={resp ? "No matching records" : "Set your filters and run a search"}
              body={resp ? "Try broadening the location or industry. We never pad results with made-up records." : "Example: Real Estate · Navi Mumbai, Maharashtra · Marketing Head"} />
          ) : (
            <Card>
              <div className="flex items-center justify-between border-b p-3 text-sm">
                <span>{rows.length} results · {selected.size} selected {resp?.credits_used ? <span className="text-muted-foreground">· {resp.credits_used} credits used on last page</span> : null}</span>
                <Button size="sm" disabled={!selected.size} onClick={() => setSaveOpen(true)}>Save to prospects</Button>
              </div>
              <Table>
                <TableHeader><TableRow>
                  <TableHead className="w-8"><Checkbox aria-label="Select all" checked={selected.size === rows.length} onCheckedChange={(v) => setSelected(v ? new Set(rows.map((r) => r._key)) : new Set())} /></TableHead>
                  {mode === "contact" && <><TableHead>Name</TableHead><TableHead>Designation</TableHead></>}
                  <TableHead>Company</TableHead><TableHead>Industry</TableHead><TableHead>Location</TableHead><TableHead>Contact data</TableHead><TableHead>Source</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r._key} data-state={selected.has(r._key) ? "selected" : undefined}>
                      <TableCell><Checkbox aria-label="Select" checked={selected.has(r._key)} onCheckedChange={() => toggle(r._key)} /></TableCell>
                      {mode === "contact" && <><TableCell className="font-medium">{r.full_name}</TableCell><TableCell className="text-xs">{r.designation ?? "—"}</TableCell></>}
                      <TableCell>
                        <div className={mode === "company" ? "font-medium" : ""}>{r.name ?? r.company_name ?? "—"}</div>
                        <div className="text-xs text-muted-foreground">{r.domain ?? r.company_domain ?? ""}{r.employee_range ? ` · ${r.employee_range} emp.` : ""}</div>
                        {r._existing_id && <Badge variant="warning" className="mt-1">Already in database</Badge>}
                      </TableCell>
                      <TableCell className="text-xs">{r.industry ?? "—"}</TableCell>
                      <TableCell className="text-xs">{[r.locality, r.city, r.state, r.country_iso2].filter(Boolean).join(", ") || "—"}</TableCell>
                      <TableCell className="space-y-0.5 text-xs">
                        {r.phone_e164 && <div>{formatPhoneDisplay(r.phone_e164)}</div>}
                        {(r.email ?? r.public_email) && <div className="flex items-center gap-1">{r.email ?? r.public_email}<VerificationBadge status={r.email_status ?? "unverified"} /></div>}
                        {mode === "contact" && !r.email && <span className="text-muted-foreground">Email not revealed</span>}
                        {mode === "company" && !r.phone_e164 && !r.public_email && <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell><SourceLabel source={r.provider_key} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {hasMore && <div className="border-t p-3 text-center"><Button variant="outline" size="sm" onClick={() => run(true)} disabled={loading}>{loading && <Spinner />}Load more</Button></div>}
            </Card>
          )}
        </div>
      </div>

      <SaveResultsDialog open={saveOpen} onOpenChange={setSaveOpen} rows={rows.filter((r) => selected.has(r._key))} onDone={() => setSelected(new Set())} />
      <SaveSearchDialog open={saveSearchOpen} onOpenChange={setSaveSearchOpen} filters={filters} mode={mode} orgId={orgId} userId={userId} />
      <BulkJobDialog open={bulkOpen} onOpenChange={setBulkOpen} filters={filters} />
    </div>
  );
}

function SaveResultsDialog({ open, onOpenChange, rows, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; rows: { _search: string; _index: number }[]; onDone: () => void }) {
  const [strategy, setStrategy] = useState("skip");
  const [campaign, setCampaign] = useState("");
  const [busy, setBusy] = useState(false);
  const { data: campaigns } = useCampaigns();
  const toast = useToast();
  const qc = useQueryClient();
  const save = async () => {
    setBusy(true);
    try {
      const bySearch = new Map<string, number[]>();
      rows.forEach((r) => bySearch.set(r._search, [...(bySearch.get(r._search) ?? []), r._index]));
      const totals = { created: 0, updated: 0, duplicate_skipped: 0, failed: 0 };
      for (const [search_id, indexes] of bySearch) {
        const r = await api.saveResults({ search_id, indexes, dedupe_strategy: strategy, campaign_id: campaign || null });
        totals.created += r.created; totals.updated += r.updated; totals.duplicate_skipped += r.duplicate_skipped; totals.failed += r.failed;
      }
      toast({ title: `Saved ${totals.created} new prospects`, body: `${totals.updated} updated · ${totals.duplicate_skipped} duplicates skipped · ${totals.failed} failed`, tone: "success" });
      qc.invalidateQueries({ queryKey: ["ls", "prospects"] });
      onDone(); onOpenChange(false);
    } catch (e) { toast({ title: "Save failed", body: errMsg(e), tone: "error" }); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Save ${rows.length} results`} description="Saved prospects are scored automatically. Duplicates are detected by domain, phone, email, registration ID and provider ID."
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button onClick={save} disabled={busy}>{busy && <Spinner />}Save</Button></>}>
      <div className="space-y-3">
        <div><Label>When a record already exists</Label>
          <NativeSelect value={strategy} onChange={(e) => setStrategy(e.target.value)}>
            <option value="skip">Skip duplicate</option><option value="update">Update existing (fill empty fields only)</option>
            <option value="merge">Merge records</option><option value="keep_separate">Keep separate records</option>
          </NativeSelect>
          <p className="mt-1 text-xs text-muted-foreground">Existing values are never overwritten automatically; all changes are kept in history.</p>
        </div>
        <div><Label>Campaign</Label><NativeSelect value={campaign} onChange={(e) => setCampaign(e.target.value)}><option value="">None</option>{campaigns?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></div>
      </div>
    </Dialog>
  );
}

function SaveSearchDialog({ open, onOpenChange, filters, mode, orgId, userId }: { open: boolean; onOpenChange: (v: boolean) => void; filters: SearchFilters; mode: string; orgId: string | null; userId: string | null }) {
  const [name, setName] = useState("");
  const toast = useToast();
  const qc = useQueryClient();
  useEffect(() => { if (open) setName(describeFilters(filters).slice(0, 80)); }, [open, filters]);
  const save = async () => {
    const { error } = await supabase.from("saved_searches").insert({ organization_id: orgId, created_by: userId, name, filters, search_type: mode });
    if (error) return toast({ title: "Could not save search", body: error.message, tone: "error" });
    toast({ title: "Search saved", tone: "success" });
    qc.invalidateQueries({ queryKey: ["ls", "saved"] });
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Save search" footer={<Button onClick={save} disabled={!name.trim()}>Save</Button>}>
      <Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} />
      <p className="mt-2 text-xs text-muted-foreground">Saved searches never run automatically unless you schedule them.</p>
    </Dialog>
  );
}
