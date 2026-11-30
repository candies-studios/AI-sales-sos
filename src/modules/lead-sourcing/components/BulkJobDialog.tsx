import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button, Checkbox, Dialog, Input, Label, NativeSelect, Spinner } from "@/components/ui";
import { fmtNumber, newIdempotencyKey } from "@/lib/utils";
import { describeFilters } from "@shared/filters.ts";
import type { SearchFilters } from "@shared/types.ts";
import { api, type Job } from "../api";
import { useCampaigns } from "../hooks";
import { ErrorBanner, Notice, useToast } from "./shared";

export function BulkJobDialog({ open, onOpenChange, filters }: { open: boolean; onOpenChange: (v: boolean) => void; filters: SearchFilters }) {
  const [qty, setQty] = useState(100);
  const [opts, setOpts] = useState({ find_contacts: true, contacts_per_company: 2, verify_email: false, enrich: false, dedupe_strategy: "skip" });
  const [campaignId, setCampaignId] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { data: campaigns } = useCampaigns();
  const toast = useToast();
  const nav = useNavigate();
  const qc = useQueryClient();

  const close = (v: boolean) => { if (!v) { setJob(null); setError(null); } onOpenChange(v); };

  const estimate = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.jobEstimate({ filters, requested_quantity: qty, options: opts, campaign_id: campaignId || null, idempotency_key: newIdempotencyKey("job") });
      setJob(r.job);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const confirm = async (allowPartial = false) => {
    if (!job) return;
    setBusy(true); setError(null);
    try {
      await api.jobAction("confirm", job.id, { allow_partial: allowPartial });
      toast({ title: "Sourcing job queued", body: "You can follow progress on the Sourcing Jobs page.", tone: "success" });
      qc.invalidateQueries({ queryKey: ["ls", "jobs"] });
      close(false);
      nav("../jobs");
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const e = job?.estimate;
  return (
    <Dialog open={open} onOpenChange={close} wide title="Bulk sourcing" description={describeFilters(filters)}
      footer={!job
        ? <><Button variant="outline" onClick={() => close(false)}>Cancel</Button><Button onClick={estimate} disabled={busy || qty < 1}>{busy && <Spinner />}Estimate</Button></>
        : <><Button variant="outline" onClick={() => setJob(null)}>Back</Button>
            {e && !e.sufficient && <Button variant="secondary" onClick={() => confirm(true)} disabled={busy}>Run until credits run out</Button>}
            <Button onClick={() => confirm(false)} disabled={busy || (e ? !e.sufficient : false)}>{busy && <Spinner />}Confirm & start</Button></>}>
      <ErrorBanner error={error} />
      {!job ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label>How many companies?</Label><Input type="number" min={1} max={50000} value={qty} onChange={(ev) => setQty(Number(ev.target.value))} /></div>
          <div><Label>Add to campaign</Label><NativeSelect value={campaignId} onChange={(ev) => setCampaignId(ev.target.value)}><option value="">None</option>{campaigns?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></div>
          <div className="space-y-2 sm:col-span-2">
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={opts.find_contacts} onCheckedChange={(v) => setOpts({ ...opts, find_contacts: v })} />Find decision-makers for each company</label>
            {opts.find_contacts && <div className="ml-6 flex items-center gap-2 text-sm">Up to <Input className="h-8 w-16" type="number" min={1} max={5} value={opts.contacts_per_company} onChange={(ev) => setOpts({ ...opts, contacts_per_company: Number(ev.target.value) })} /> per company</div>}
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={opts.verify_email} disabled={!opts.find_contacts} onCheckedChange={(v) => setOpts({ ...opts, verify_email: v })} />Verify contact emails</label>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={opts.enrich} onCheckedChange={(v) => setOpts({ ...opts, enrich: v })} />AI enrichment (summary, requirements, approach)</label>
            <div className="flex items-center gap-2 text-sm">If a company already exists:
              <NativeSelect className="h-8 w-56" value={opts.dedupe_strategy} onChange={(ev) => setOpts({ ...opts, dedupe_strategy: ev.target.value })}>
                <option value="skip">Skip it</option><option value="update">Fill in missing fields</option><option value="merge">Merge keywords & profiles</option>
              </NativeSelect>
            </div>
          </div>
        </div>
      ) : e && (
        <div className="space-y-3 text-sm">
          {e.notes.map((n, i) => <Notice key={i}>{n}</Notice>)}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Matching (provider)" value={e.available == null ? "Not reported" : fmtNumber(e.available)} />
            <Stat label="Expected records" value={fmtNumber(e.expected_records)} />
            <Stat label="Estimated credits" value={fmtNumber(e.estimated_credits)} />
            <Stat label="Your balance" value={fmtNumber(e.balance)} warn={!e.sufficient} />
          </div>
          <table className="w-full text-xs"><tbody>
            {Object.entries(e.breakdown).map(([k, v]) => <tr key={k} className="border-b"><td className="py-1 capitalize">{k.replace(/_/g, " ")}</td><td className="py-1 text-right tabular-nums">{fmtNumber(v)} credits</td></tr>)}
            <tr><td className="py-1">Estimated provider API cost (platform)</td><td className="py-1 text-right tabular-nums">${e.estimated_provider_cost.toFixed(2)}</td></tr>
          </tbody></table>
          <p className="text-xs text-muted-foreground">Providers: {e.providers.join(", ")}{e.excluded.length ? ` · Excluded: ${e.excluded.map((x) => x.key).join(", ")}` : ""}</p>
        </div>
      )}
    </Dialog>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return <div className="rounded-md border p-2"><p className="text-[11px] text-muted-foreground">{label}</p><p className={`text-lg font-semibold tabular-nums ${warn ? "text-red-600" : ""}`}>{value}</p></div>;
}
