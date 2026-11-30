import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Pause, Play, RotateCcw, XCircle } from "lucide-react";
import { Badge, Button, Card, Progress, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate, fmtNumber } from "@/lib/utils";
import { api, type Job } from "../api";
import { useLeadSourcing } from "../context";
import { downloadCsv } from "../export";
import { EmptyState, PageHeader, errMsg, useToast } from "../components/shared";

const STATUS: Record<string, "success" | "info" | "warning" | "danger" | "secondary" | "outline"> = {
  pending_confirmation: "outline", queued: "secondary", running: "info", paused: "warning", completed: "success", failed: "danger", cancelled: "secondary",
};

export default function Jobs() {
  const { orgId } = useLeadSourcing();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ["ls", "jobs", orgId], enabled: !!orgId, refetchInterval: 15_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("sourcing_jobs").select("*").eq("organization_id", orgId!).order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      return data as Job[];
    },
  });

  // Live progress via Supabase Realtime (RLS applies to realtime too)
  useEffect(() => {
    if (!orgId) return;
    const ch = supabase.channel(`ls-jobs-${orgId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "sourcing_jobs", filter: `organization_id=eq.${orgId}` }, () => qc.invalidateQueries({ queryKey: ["ls", "jobs", orgId] }))
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [orgId, qc]);

  const act = async (action: "pause" | "resume" | "cancel" | "retry", id: string) => {
    try { await api.jobAction(action, id); qc.invalidateQueries({ queryKey: ["ls", "jobs"] }); }
    catch (e) { toast({ title: `Could not ${action} job`, body: errMsg(e), tone: "error" }); }
  };
  const failedReport = async (id: string) => {
    const { data } = await supabase.from("sourcing_job_results").select("provider_key, provider_record_id, outcome, error, created_at").eq("job_id", id).eq("outcome", "failed");
    downloadCsv(`job-${id.slice(0, 8)}-failed`, data ?? []);
  };

  return (
    <div>
      <PageHeader title="Sourcing Jobs" description="Bulk sourcing runs in the background in batches. Credits are charged only for records actually saved." />
      {!q.data?.length ? <EmptyState title="No sourcing jobs yet" body="Start one from Company Search → Bulk source." /> : (
        <Card>
          <Table>
            <TableHeader><TableRow><TableHead>Job</TableHead><TableHead>Status</TableHead><TableHead className="w-56">Progress</TableHead><TableHead>Saved</TableHead><TableHead>Duplicates</TableHead><TableHead>Failed</TableHead><TableHead>Credits</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>{q.data.map((j) => {
              const saved = j.created_count + j.updated_count;
              return (
                <TableRow key={j.id}>
                  <TableCell><div className="font-medium">{j.name}</div><div className="text-xs text-muted-foreground">{fmtDate(j.created_at)}</div>{j.last_error && <div className="mt-1 max-w-xs text-xs text-amber-700">{j.last_error}</div>}</TableCell>
                  <TableCell><Badge variant={STATUS[j.status] ?? "outline"}>{j.status.replace("_", " ")}</Badge>{j.exhausted && <div className="mt-1 text-[11px] text-muted-foreground">source exhausted</div>}</TableCell>
                  <TableCell><Progress value={(saved / j.requested_quantity) * 100} /><div className="mt-1 text-xs text-muted-foreground">{fmtNumber(saved)} / {fmtNumber(j.requested_quantity)} · {fmtNumber(j.processed_count)} processed</div></TableCell>
                  <TableCell className="tabular-nums">{fmtNumber(j.created_count)} new{j.updated_count ? ` · ${j.updated_count} upd.` : ""}</TableCell>
                  <TableCell className="tabular-nums">{fmtNumber(j.duplicate_count)}</TableCell>
                  <TableCell className="tabular-nums">{fmtNumber(j.failed_count)}</TableCell>
                  <TableCell className="tabular-nums">{fmtNumber(j.credits_used)} <span className="text-xs text-muted-foreground">/ est. {fmtNumber(j.estimated_credits)}</span></TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {["queued", "running"].includes(j.status) && <Button size="icon" variant="ghost" aria-label="Pause" onClick={() => act("pause", j.id)}><Pause className="h-4 w-4" /></Button>}
                    {j.status === "paused" && <Button size="icon" variant="ghost" aria-label="Resume" onClick={() => act("resume", j.id)}><Play className="h-4 w-4" /></Button>}
                    {j.status === "failed" && <Button size="icon" variant="ghost" aria-label="Retry" onClick={() => act("retry", j.id)}><RotateCcw className="h-4 w-4" /></Button>}
                    {["pending_confirmation", "queued", "running", "paused"].includes(j.status) && <Button size="icon" variant="ghost" aria-label="Cancel" onClick={() => act("cancel", j.id)}><XCircle className="h-4 w-4" /></Button>}
                    {j.failed_count > 0 && <Button size="icon" variant="ghost" aria-label="Download failed records" onClick={() => failedReport(j.id)}><Download className="h-4 w-4" /></Button>}
                  </TableCell>
                </TableRow>
              );
            })}</TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
