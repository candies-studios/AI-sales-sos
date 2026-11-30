import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Megaphone, Pencil, Play, Trash2 } from "lucide-react";
import { Badge, Button, Card, Dialog, Input, Label, NativeSelect, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate } from "@/lib/utils";
import { describeFilters } from "@shared/filters.ts";
import type { SearchFilters } from "@shared/types.ts";
import { useLeadSourcing } from "../context";
import { ConfirmDialog, EmptyState, PageHeader, useToast } from "../components/shared";

interface Saved { id: string; name: string; search_type: string; filters: SearchFilters; last_run_at: string | null; run_count: number; schedule_enabled: boolean; schedule_cron: string | null; schedule_quantity: number; created_at: string }

export default function SavedSearches() {
  const { orgId, userId } = useLeadSourcing();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [edit, setEdit] = useState<Saved | null>(null);
  const [del, setDel] = useState<Saved | null>(null);
  const q = useQuery({
    queryKey: ["ls", "saved", orgId], enabled: !!orgId,
    queryFn: async () => {
      const { data, error } = await supabase.from("saved_searches").select("*").eq("organization_id", orgId!).order("updated_at", { ascending: false });
      if (error) throw error;
      return data as Saved[];
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["ls", "saved"] });
  const run = (s: Saved) => nav(`../${s.search_type === "contact" ? "decision-makers" : "companies"}?saved=${s.id}`);
  const duplicate = async (s: Saved) => {
    await supabase.from("saved_searches").insert({ organization_id: orgId, created_by: userId, name: `${s.name} (copy)`, filters: s.filters, search_type: s.search_type });
    refresh();
  };
  const toCampaign = async (s: Saved) => {
    const { error } = await supabase.from("sourcing_campaigns").insert({ organization_id: orgId, owner_id: userId, name: s.name, saved_search_id: s.id, target_service: s.filters.target_service ?? null });
    if (error) return toast({ title: "Could not create campaign", body: error.message, tone: "error" });
    qc.invalidateQueries({ queryKey: ["ls", "campaigns"] });
    toast({ title: "Campaign created", tone: "success" });
  };

  return (
    <div>
      <PageHeader title="Saved Searches" description="Re-run, duplicate or turn a search into a sourcing campaign. Searches only run when you run them, unless you explicitly schedule one." />
      {!q.data?.length ? <EmptyState title="No saved searches" body="Use “Save search” on the Company Search or Decision Makers pages." /> : (
        <Card><Table>
          <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Filters</TableHead><TableHead>Runs</TableHead><TableHead>Last run</TableHead><TableHead>Schedule</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{q.data.map((s) => (
            <TableRow key={s.id}>
              <TableCell className="font-medium">{s.name}<div><Badge variant="outline">{s.search_type}</Badge></div></TableCell>
              <TableCell className="max-w-md text-xs text-muted-foreground">{describeFilters(s.filters)}</TableCell>
              <TableCell className="tabular-nums">{s.run_count}</TableCell>
              <TableCell className="text-xs">{fmtDate(s.last_run_at)}</TableCell>
              <TableCell className="text-xs">{s.schedule_enabled ? <Badge variant="info">{s.schedule_cron}</Badge> : "Manual"}</TableCell>
              <TableCell className="whitespace-nowrap text-right">
                <Button size="icon" variant="ghost" aria-label="Run again" onClick={() => run(s)}><Play className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label="Edit" onClick={() => setEdit(s)}><Pencil className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label="Duplicate" onClick={() => duplicate(s)}><Copy className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label="Create campaign" onClick={() => toCampaign(s)}><Megaphone className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label="Delete" onClick={() => setDel(s)}><Trash2 className="h-4 w-4" /></Button>
              </TableCell>
            </TableRow>
          ))}</TableBody>
        </Table></Card>
      )}
      {edit && <EditDialog s={edit} onClose={() => { setEdit(null); refresh(); }} />}
      <ConfirmDialog open={!!del} onOpenChange={() => setDel(null)} destructive title="Delete saved search?" body={`“${del?.name}” will be removed. Prospects already saved are not affected.`} confirmLabel="Delete"
        onConfirm={async () => { await supabase.from("saved_searches").delete().eq("id", del!.id); setDel(null); refresh(); }} />
    </div>
  );
}

function EditDialog({ s, onClose }: { s: Saved; onClose: () => void }) {
  const [name, setName] = useState(s.name);
  const [cron, setCron] = useState(s.schedule_cron ?? "");
  const [qty, setQty] = useState(s.schedule_quantity ?? 50);
  const [enabled, setEnabled] = useState(s.schedule_enabled);
  const save = async () => {
    const on = enabled && !!cron;
    await supabase.from("saved_searches").update({
      name, schedule_cron: cron || null, schedule_enabled: on, schedule_quantity: qty,
      next_run_at: on && !s.schedule_enabled ? new Date().toISOString() : on ? undefined : null,
    }).eq("id", s.id);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Edit saved search" footer={<Button onClick={save}>Save</Button>}>
      <div className="space-y-3">
        <div><Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label>Repeat</Label><NativeSelect value={cron} onChange={(e) => setCron(e.target.value)}><option value="">Never (manual only)</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></NativeSelect></div>
          <div><Label>Records per run</Label><Input type="number" min={1} max={5000} value={qty} onChange={(e) => setQty(Number(e.target.value))} /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} disabled={!cron} onChange={(e) => setEnabled(e.target.checked)} />I want this search to run automatically (each run creates a bulk job and uses credits)</label>
        <p className="text-xs text-muted-foreground">Requires a plan with bulk sourcing. Duplicates are skipped, so each run only adds new companies.</p>
      </div>
    </Dialog>
  );
}
