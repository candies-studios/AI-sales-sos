import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock } from "lucide-react";
import { Badge, Card, CardContent, CardHeader, CardTitle, Spinner } from "@/components/ui";
import { api } from "../api";
import { ErrorBanner, Notice, PageHeader } from "../components/shared";

export default function Integrations() {
  const q = useQuery({ queryKey: ["ls", "providers"], queryFn: api.providers });
  const d = q.data;
  const Status = ({ ok, waiting }: { ok: boolean; waiting: string | null }) => ok
    ? <Badge variant="success"><CheckCircle2 className="h-3 w-3" />Ready</Badge>
    : <Badge variant="warning" title={waiting ?? ""}><Clock className="h-3 w-3" />{waiting ?? "Not ready"}</Badge>;

  return (
    <div>
      <PageHeader title="Integrations" description="Data providers, AI and CRM connections. API keys live only in server-side secrets and are never sent to the browser." />
      <ErrorBanner error={q.error} />
      {q.isLoading ? <Spinner /> : d && (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <Card><CardHeader><CardTitle>Claude AI</CardTitle></CardHeader><CardContent className="space-y-1 text-sm"><Status ok={d.ai.configured} waiting={d.ai.waiting_for} /><p className="text-xs text-muted-foreground">Model: {d.ai.model}</p></CardContent></Card>
            <Card><CardHeader><CardTitle>CRM transfer</CardTitle></CardHeader><CardContent><Status ok={d.crm.configured} waiting={d.crm.waiting_for} /></CardContent></Card>
            <Card><CardHeader><CardTitle>Bulk job worker</CardTitle></CardHeader><CardContent><Status ok={d.worker.configured} waiting={d.worker.waiting_for} /></CardContent></Card>
          </div>
          <Card>
            <CardHeader><CardTitle>Data providers</CardTitle></CardHeader>
            <CardContent className="divide-y">
              {d.providers.map((p) => (
                <div key={p.key} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <div>
                    <p className="font-medium">{p.name}</p>
                    <div className="mt-1 flex flex-wrap gap-1">{p.capabilities.map((c) => <Badge key={c} variant="outline">{c.replace(/_/g, " ")}</Badge>)}{!p.allow_content_storage && <Badge variant="warning">live display only</Badge>}</div>
                  </div>
                  <Status ok={p.usable} waiting={p.waiting_for} />
                </div>
              ))}
            </CardContent>
          </Card>
          <Notice>Only providers whose terms authorise the intended collection, storage and commercial use should be enabled. The engine never scrapes LinkedIn or other websites and never bypasses logins or CAPTCHAs.</Notice>
        </div>
      )}
    </div>
  );
}
