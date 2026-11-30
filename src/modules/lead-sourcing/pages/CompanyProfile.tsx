import { useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, Eye, Globe, MapPin, Phone, RefreshCw, Sparkles, UserSearch } from "lucide-react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { fmtDate, newIdempotencyKey } from "@/lib/utils";
import { formatPhoneDisplay } from "@shared/normalize.ts";
import type { CriterionResult } from "@shared/scoring.ts";
import { api } from "../api";
import { useCampaigns } from "../hooks";
import { AiLabel, ErrorBanner, Notice, PageHeader, ScoreBadge, ScoreBreakdown, SourceLabel, VerificationBadge, WaitingProviders, errMsg, useToast } from "../components/shared";
import { OutreachComposer } from "../components/OutreachComposer";

export default function CompanyProfile() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<{ key: string; reason: string }[]>([]);
  const [outreachFor, setOutreachFor] = useState<string | null | undefined>(undefined);
  const { data: campaigns } = useCampaigns();

  const q = useQuery({
    queryKey: ["ls", "company", id], enabled: !!id,
    queryFn: async () => {
      const [c, contacts, scores, enrich, sources, history] = await Promise.all([
        supabase.from("prospect_companies").select("*").eq("id", id!).single(),
        supabase.from("prospect_contacts").select("*").eq("company_id", id!).is("archived_at", null).order("created_at"),
        supabase.from("prospect_scores").select("*").eq("company_id", id!),
        supabase.from("prospect_enrichment").select("*").eq("company_id", id!).eq("status", "completed").order("created_at", { ascending: false }).limit(1),
        supabase.from("prospect_sources").select("provider_key, provider_record_id, fetched_at, field_provenance").eq("company_id", id!),
        supabase.from("prospect_change_history").select("change_type, source, created_at, after").eq("entity_id", id!).order("created_at", { ascending: false }).limit(20),
      ]);
      if (c.error) throw c.error;
      return { company: c.data, contacts: contacts.data ?? [], scores: scores.data ?? [], enrichment: enrich.data?.[0] ?? null, sources: sources.data ?? [], history: history.data ?? [] };
    },
  });

  const act = async (name: string, fn: () => Promise<string | void>) => {
    setBusy(name);
    try { const msg = await fn(); if (msg) toast({ title: msg, tone: "success" }); qc.invalidateQueries({ queryKey: ["ls", "company", id] }); }
    catch (e) { toast({ title: `${name} failed`, body: errMsg(e), tone: "error" }); }
    finally { setBusy(null); }
  };

  if (q.isLoading) return <div className="p-10 text-center"><Spinner /></div>;
  if (q.error || !q.data) return <ErrorBanner error={q.error ?? "Company not found"} />;
  const { company: c, contacts, scores, enrichment, sources, history } = q.data;
  const companyScore = scores.find((s) => !s.contact_id);
  const ai = enrichment?.ai_insights as Record<string, unknown> | undefined;
  const reg = c.registration as Record<string, { value: string; source: string; verified: boolean }>;
  const campaignService = campaigns?.find((x) => x.id === c.campaign_id)?.target_service;

  return (
    <div>
      <PageHeader title={c.name} description={[c.industry, c.sub_industry].filter(Boolean).join(" · ") || "Industry not classified"}
        actions={<>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("Find contacts", async () => { const r = await api.findContacts(c.id); setWaiting(r.waiting_providers); return r.message ?? `${r.created} new decision-makers found`; })}>{busy === "Find contacts" ? <Spinner /> : <UserSearch className="h-4 w-4" />}Find more contacts</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("Enrich", async () => { const r = await api.enrich([c.id], campaignService ?? undefined, newIdempotencyKey("enrich")); if (!r.results[0]?.ok) throw new Error(r.results[0]?.error); return "AI research updated"; })}>{busy === "Enrich" ? <Spinner /> : <Sparkles className="h-4 w-4" />}Enrich</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setOutreachFor(null)}>Generate pitch</Button>
          <Button size="sm" disabled={!!busy || !!c.crm_transferred_at} onClick={() => act("CRM transfer", async () => { const r = await api.crmTransfer({ items: [{ company_id: c.id }], follow_up: { title: `Follow up: ${c.name}`, due_at: new Date(Date.now() + 2 * 86400000).toISOString() } }); return r.transferred ? "Added to CRM with a follow-up task" : r.already_in_crm ? "Already in CRM" : r.errors[0]; })}>{c.crm_transferred_at ? "In CRM" : "Add to CRM + follow-up"}</Button>
        </>} />
      <WaitingProviders items={waiting} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><Building2 className="h-4 w-4" />Company overview</CardTitle></CardHeader>
            <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
              <Field icon={<Globe className="h-3.5 w-3.5" />} label="Website">{c.website ? <a className="text-primary hover:underline" href={c.website} target="_blank" rel="noreferrer noopener">{c.domain}</a> : "—"}</Field>
              <Field icon={<MapPin className="h-3.5 w-3.5" />} label="Location">{[c.locality, c.city, c.district, c.state, c.postal_code, c.country_iso2].filter(Boolean).join(", ") || "—"}</Field>
              <Field icon={<Phone className="h-3.5 w-3.5" />} label="Business phone">{c.phone_e164 ? <span className="flex items-center gap-1">{formatPhoneDisplay(c.phone_e164)}<VerificationBadge status={c.phone_status} /></span> : "—"}</Field>
              <Field label="Public email">{c.public_email ? <span className="flex items-center gap-1">{c.public_email}<VerificationBadge status={c.email_status} /></span> : "—"}</Field>
              <Field label="Company size">{c.employee_range ? `${c.employee_range} employees` : "—"}{c.employee_count ? ` (${c.employee_count})` : ""}</Field>
              <Field label="Business model">{c.market_type?.toUpperCase() ?? "—"}</Field>
              <div className="sm:col-span-2"><Field label="Description (from source)">{c.description ?? <span className="text-muted-foreground">Not provided by source</span>}</Field></div>
              {Object.keys(reg ?? {}).length > 0 && (
                <div className="sm:col-span-2"><Field label="Registration">{Object.entries(reg).map(([k, v]) => (
                  <Badge key={k} variant={v.verified ? "success" : "outline"} className="mr-1" title={v.verified ? "Verified registration" : `Unverified — provided by ${v.source}`}>{k.toUpperCase()}: {v.value} {v.verified ? "✓" : "(unverified)"}</Badge>
                ))}</Field></div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Decision-makers</CardTitle></CardHeader>
            <CardContent>
              {!contacts.length ? <p className="py-4 text-sm text-muted-foreground">No decision-makers yet. Use “Find more contacts”.</p> : (
                <Table>
                  <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Designation</TableHead><TableHead>Email</TableHead><TableHead>Phone</TableHead><TableHead>Score</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>{contacts.map((ct) => {
                    const s = scores.find((x) => x.contact_id === ct.id);
                    return (
                      <TableRow key={ct.id}>
                        <TableCell className="font-medium">{ct.full_name}{ct.profile_url && <a className="ml-1 text-xs text-primary" href={ct.profile_url} target="_blank" rel="noreferrer noopener">profile</a>}<div><SourceLabel source={ct.primary_source} /></div></TableCell>
                        <TableCell className="text-xs">{ct.designation ?? "—"}</TableCell>
                        <TableCell className="text-xs">{ct.email ? <div className="space-y-0.5">{ct.email}<div><VerificationBadge status={ct.email_status} /></div></div> : "—"}</TableCell>
                        <TableCell className="text-xs">{ct.phone_e164 ? <div className="space-y-0.5">{formatPhoneDisplay(ct.phone_e164)}<div><VerificationBadge status={ct.phone_status} /></div></div> : "—"}</TableCell>
                        <TableCell><ScoreBadge score={s?.total} category={s?.category} /></TableCell>
                        <TableCell className="space-x-1 whitespace-nowrap text-right">
                          {!ct.email && ct.primary_source === "apollo" && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act("Reveal", async () => { const r = await api.revealContact(ct.id); return r.revealed ? "Contact details revealed" : r.message; })}><Eye className="h-3.5 w-3.5" />Reveal</Button>}
                          {(ct.email || ct.phone_e164) && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act("Verify", async () => { await api.verify({ contact_ids: [ct.id], channels: ["email", "phone"], use_provider: true, idempotency_key: newIdempotencyKey("verify") }); return "Verification complete"; })}>Verify</Button>}
                          <Button size="sm" variant="ghost" onClick={() => setOutreachFor(ct.id)}>Pitch</Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}</TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2">AI intelligence <AiLabel /></CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              {!ai ? <p className="text-muted-foreground">No AI research yet. Click “Enrich” to generate a summary, likely requirements and a suggested approach.</p> : (
                <>
                  <Notice>Everything in this panel is generated by AI from the sourced data above. Verify before relying on it.</Notice>
                  <Field label="Summary">{String(ai.company_summary ?? "")}</Field>
                  {Array.isArray(ai.products_services) && ai.products_services.length > 0 && <Field label="Products & services (as evidenced)">{(ai.products_services as string[]).join(", ")}</Field>}
                  <Field label="Likely target customers">{String(ai.target_customers ?? "—")}</Field>
                  <Field label="Potential requirements"><ul className="list-disc pl-4">{(ai.potential_requirements as string[] ?? []).map((r, i) => <li key={i}>{r}</li>)}</ul></Field>
                  <Field label="Recommended contacts">{(ai.recommended_designations as string[] ?? []).join(", ")}</Field>
                  <Field label={`Target fit: ${(ai.relevance as { fit?: string })?.fit ?? "unknown"}`}><ul className="list-disc pl-4">{((ai.relevance as { reasons?: string[] })?.reasons ?? []).map((r, i) => <li key={i}>{r}</li>)}</ul></Field>
                  <Field label="Suggested approach">{String(ai.suggested_approach ?? "—")}</Field>
                  {Array.isArray(ai.data_gaps) && ai.data_gaps.length > 0 && <Field label="Data gaps">{(ai.data_gaps as string[]).join("; ")}</Field>}
                  <p className="text-xs text-muted-foreground">Generated {fmtDate(enrichment!.created_at)} · {enrichment!.model}</p>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="flex items-center justify-between">Lead score <ScoreBadge score={companyScore?.total} category={companyScore?.category} /></CardTitle></CardHeader>
            <CardContent>
              {companyScore ? (
                <>
                  <div className="mb-3 grid grid-cols-3 gap-2 text-center text-xs">
                    <div className="rounded border p-1.5"><div className="text-base font-semibold">{companyScore.icp_fit}</div>ICP fit</div>
                    <div className="rounded border p-1.5"><div className="text-base font-semibold">{companyScore.contact_completeness}</div>Completeness</div>
                    <div className="rounded border p-1.5"><div className="text-base font-semibold">{companyScore.data_confidence}</div>Confidence</div>
                  </div>
                  <ScoreBreakdown breakdown={companyScore.breakdown as CriterionResult[]} />
                </>
              ) : <p className="text-sm text-muted-foreground">Not scored yet.</p>}
              <Button size="sm" variant="ghost" className="mt-2" onClick={() => act("Rescore", async () => { await api.rescore([c.id]); return "Score recalculated"; })}><RefreshCw className="h-3.5 w-3.5" />Recalculate</Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Source information</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-xs">
              {sources.map((s) => <div key={s.provider_key + s.provider_record_id} className="flex items-center justify-between"><SourceLabel source={s.provider_key} /><span className="text-muted-foreground">fetched {fmtDate(s.fetched_at)}</span></div>)}
              <div className="border-t pt-2">Discovered {fmtDate(c.discovery_date)} · Updated {fmtDate(c.updated_at)} · Last verified {fmtDate(c.last_verified_at)}</div>
              <div>Data confidence: {c.data_confidence ?? "—"}</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Change history</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-xs">
              {history.map((h, i) => <div key={i} className="flex justify-between gap-2"><span className="capitalize">{h.change_type.replace("_", " ")}{h.source ? ` · ${h.source}` : ""}</span><span className="text-muted-foreground">{fmtDate(h.created_at)}</span></div>)}
            </CardContent>
          </Card>
        </div>
      </div>

      {outreachFor !== undefined && <OutreachComposer companyId={c.id} contactId={outreachFor} onClose={() => setOutreachFor(undefined)} />}
    </div>
  );
}

function Field({ label, icon, children }: { label: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return <div><p className="mb-0.5 flex items-center gap-1 text-xs font-medium text-muted-foreground">{icon}{label}</p><div>{children}</div></div>;
}
