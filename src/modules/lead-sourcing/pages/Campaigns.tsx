import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, Input, Label, NativeSelect, Textarea } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate } from "@/lib/utils";
import { useLeadSourcing } from "../context";
import { useCampaigns } from "../hooks";
import { EmptyState, PageHeader, useToast } from "../components/shared";

export default function Campaigns() {
  const { orgId, userId } = useLeadSourcing();
  const { data } = useCampaigns();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", target_service: "" });

  const create = async () => {
    const { error } = await supabase.from("sourcing_campaigns").insert({ organization_id: orgId, owner_id: userId, ...form });
    if (error) return toast({ title: "Could not create campaign", body: error.message, tone: "error" });
    qc.invalidateQueries({ queryKey: ["ls", "campaigns"] });
    setOpen(false); setForm({ name: "", description: "", target_service: "" });
  };
  const setStatus = async (id: string, status: string) => {
    await supabase.from("sourcing_campaigns").update({ status }).eq("id", id);
    qc.invalidateQueries({ queryKey: ["ls", "campaigns"] });
  };

  return (
    <div>
      <PageHeader title="Sourcing Campaigns" description="Group prospects by target market, e.g. “Dubai Real Estate Prospects” or “Pune Manufacturers 50–500”."
        actions={<Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New campaign</Button>} />
      {!data?.length ? <EmptyState title="No campaigns yet" action={<Button onClick={() => setOpen(true)}>Create campaign</Button>} /> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.map((c) => (
            <Card key={c.id}>
              <CardHeader><CardTitle className="flex items-center justify-between">{c.name}<Badge variant={c.status === "active" ? "success" : "secondary"}>{c.status}</Badge></CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                {c.description && <p className="text-muted-foreground">{c.description}</p>}
                {c.target_service && <p className="text-xs"><span className="text-muted-foreground">Selling:</span> {c.target_service}</p>}
                <p className="text-xs text-muted-foreground">Created {fmtDate(c.created_at)}</p>
                <div className="flex gap-2 pt-1">
                  <Link to={`../database?campaign=${c.id}`}><Button size="sm" variant="outline">View prospects</Button></Link>
                  <NativeSelect className="h-8 w-32" value={c.status} onChange={(e) => setStatus(c.id, e.target.value)}>
                    {["draft", "active", "paused", "completed", "archived"].map((s) => <option key={s} value={s}>{s}</option>)}
                  </NativeSelect>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen} title="New sourcing campaign" footer={<Button onClick={create} disabled={!form.name.trim()}>Create</Button>}>
        <div className="space-y-3">
          <div><Label>Name</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Dubai Real Estate Prospects" /></div>
          <div><Label>What are you selling to them?</Label><Input value={form.target_service} onChange={(e) => setForm({ ...form, target_service: e.target.value })} placeholder="Digital marketing / property lead generation" /></div>
          <div><Label>Description</Label><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
        </div>
      </Dialog>
    </div>
  );
}
