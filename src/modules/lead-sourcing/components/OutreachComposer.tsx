import { useState } from "react";
import { Copy } from "lucide-react";
import { Badge, Button, Dialog, Input, Label, NativeSelect, Spinner, Textarea } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { newIdempotencyKey } from "@/lib/utils";
import { api, type OutreachDraft } from "../api";
import { useLeadSourcing } from "../context";
import { AiLabel, ErrorBanner, Notice, useToast } from "./shared";

const LANGS = [["en", "English"], ["hi", "Hindi"], ["mr", "Marathi"], ["gu", "Gujarati"], ["ta", "Tamil"], ["te", "Telugu"], ["kn", "Kannada"], ["bn", "Bengali"], ["ar", "Arabic"], ["fr", "French"], ["de", "German"], ["es", "Spanish"]];

export function OutreachComposer({ companyId, contactId, onClose }: { companyId: string; contactId: string | null; onClose: () => void }) {
  const { userId } = useLeadSourcing();
  const [form, setForm] = useState({ channel: "email", purpose: "introduction", tone: "professional", language: "en", length: "short", product_context: "" });
  const [draft, setDraft] = useState<OutreachDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toast = useToast();
  const set = (k: keyof typeof form, v: string) => setForm({ ...form, [k]: v });

  const generate = async () => {
    setBusy(true); setError(null);
    try { const r = await api.outreach({ company_id: companyId, contact_id: contactId, ...form, idempotency_key: newIdempotencyKey("outreach") }); setDraft(r.draft); }
    catch (e) { setError(e); } finally { setBusy(false); }
  };
  const saveDraft = async (status: "draft" | "approved") => {
    if (!draft) return;
    const { error } = await supabase.from("outreach_drafts").update({ subject: draft.subject, body: draft.body, status, ...(status === "approved" ? { approved_by: userId, approved_at: new Date().toISOString() } : {}) }).eq("id", draft.id);
    if (error) return toast({ title: "Save failed", body: error.message, tone: "error" });
    toast({ title: status === "approved" ? "Draft approved" : "Draft saved", tone: "success" });
    if (status === "approved") onClose();
  };

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} wide title="AI outreach assistant" description="Drafts are never sent automatically. Edit, approve, then send from your CRM or messaging tool."
      footer={draft ? <>
        <Button variant="outline" onClick={() => { navigator.clipboard.writeText(`${draft.subject ? draft.subject + "\n\n" : ""}${draft.body}`); toast({ title: "Copied", tone: "info" }); }}><Copy className="h-4 w-4" />Copy</Button>
        <Button variant="outline" onClick={() => saveDraft("draft")}>Save draft</Button>
        <Button onClick={() => saveDraft("approved")}>Approve</Button>
      </> : <Button onClick={generate} disabled={busy || form.product_context.trim().length < 10}>{busy && <Spinner />}Generate</Button>}>
      <ErrorBanner error={error} />
      {!draft ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <div><Label>Channel</Label><NativeSelect value={form.channel} onChange={(e) => set("channel", e.target.value)}><option value="email">Email</option><option value="linkedin">LinkedIn note</option><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="call_script">Call script</option></NativeSelect></div>
          <div><Label>Purpose</Label><NativeSelect value={form.purpose} onChange={(e) => set("purpose", e.target.value)}><option value="introduction">Introduction</option><option value="pitch">Sales pitch</option><option value="proposal">Proposal</option><option value="follow_up">Follow-up</option></NativeSelect></div>
          <div><Label>Language</Label><NativeSelect value={form.language} onChange={(e) => set("language", e.target.value)}>{LANGS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</NativeSelect></div>
          <div><Label>Tone</Label><NativeSelect value={form.tone} onChange={(e) => set("tone", e.target.value)}><option>professional</option><option>friendly</option><option>concise</option><option>consultative</option><option>formal</option></NativeSelect></div>
          <div><Label>Length</Label><NativeSelect value={form.length} onChange={(e) => set("length", e.target.value)}><option value="short">Short</option><option value="detailed">Detailed</option></NativeSelect></div>
          <div className="sm:col-span-3"><Label>Your product or service *</Label><Textarea value={form.product_context} onChange={(e) => set("product_context", e.target.value)} placeholder="e.g. We run performance-marketing campaigns that generate site-visit leads for residential projects in MMR, typically at ₹300–600 per lead." /></div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2"><AiLabel />{draft.eligibility.eligible ? <Badge variant="success">Channel eligible</Badge> : <Badge variant="danger">Not eligible to send</Badge>}{draft.eligibility.jurisdiction && <Badge variant="outline">{draft.eligibility.jurisdiction}</Badge>}</div>
          {(draft.eligibility.reasons.length > 0 || draft.eligibility.requires.length > 0) && (
            <Notice tone={draft.eligibility.eligible ? "info" : "warning"}>
              {draft.eligibility.reasons.join(" ")}{draft.eligibility.requires.length ? ` Required before sending: ${draft.eligibility.requires.map((r) => r.replace(/_/g, " ")).join(", ")}.` : ""}
            </Notice>
          )}
          {draft.subject !== null && <div><Label>Subject</Label><Input value={draft.subject ?? ""} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></div>}
          <div><Label>Message</Label><Textarea className="min-h-[220px]" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></div>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Regenerate with different settings</Button>
        </div>
      )}
    </Dialog>
  );
}
