import { useState } from "react";
import Papa from "papaparse";
import readXlsxFile from "read-excel-file";
import { useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { Button, Checkbox, Dialog, Label, NativeSelect, Progress, Spinner } from "@/components/ui";
import { api } from "../api";
import { useCountries } from "../hooks";
import { ErrorBanner, Notice, useToast } from "./shared";

const FIELDS: { key: string; label: string; aliases: string[] }[] = [
  { key: "company_name", label: "Company name *", aliases: ["company", "company name", "organisation", "organization", "business name", "firm"] },
  { key: "website", label: "Website", aliases: ["website", "url", "domain", "web"] },
  { key: "industry", label: "Industry", aliases: ["industry", "category", "sector"] },
  { key: "sub_industry", label: "Sub-industry", aliases: ["sub industry", "subcategory", "sub-category"] },
  { key: "description", label: "Description", aliases: ["description", "about"] },
  { key: "employee_count", label: "Employee count", aliases: ["employees", "employee count", "headcount", "size"] },
  { key: "country", label: "Country", aliases: ["country"] },
  { key: "state", label: "State", aliases: ["state", "province", "emirate", "region"] },
  { key: "city", label: "City", aliases: ["city", "town"] },
  { key: "district", label: "District", aliases: ["district"] },
  { key: "postal_code", label: "PIN / postal code", aliases: ["pin", "pincode", "pin code", "zip", "postal code", "postcode"] },
  { key: "locality", label: "Locality / area", aliases: ["locality", "area", "industrial area"] },
  { key: "address", label: "Address", aliases: ["address", "full address"] },
  { key: "company_phone", label: "Company phone", aliases: ["phone", "company phone", "landline", "telephone", "contact number"] },
  { key: "company_email", label: "Company email", aliases: ["company email", "office email", "general email"] },
  { key: "gstin", label: "GSTIN", aliases: ["gstin", "gst", "gst number"] },
  { key: "cin", label: "CIN", aliases: ["cin"] },
  { key: "udyam", label: "Udyam no.", aliases: ["udyam", "udyam registration", "msme number"] },
  { key: "contact_name", label: "Contact name", aliases: ["contact", "contact name", "name", "person", "full name"] },
  { key: "designation", label: "Designation", aliases: ["designation", "title", "job title", "position", "role"] },
  { key: "contact_email", label: "Contact email", aliases: ["email", "contact email", "e-mail", "email id"] },
  { key: "contact_phone", label: "Contact mobile", aliases: ["mobile", "contact phone", "mobile number", "cell", "whatsapp"] },
  { key: "profile_url", label: "Profile URL", aliases: ["linkedin", "profile", "profile url"] },
];

function autoMap(headers: string[]): Record<string, string> {
  const m: Record<string, string> = {};
  for (const h of headers) {
    const n = h.toLowerCase().trim();
    const f = FIELDS.find((f) => f.aliases.includes(n)) ?? FIELDS.find((f) => f.aliases.some((a) => n.includes(a)));
    if (f && !Object.values(m).includes(f.key)) m[h] = f.key;
  }
  return m;
}

export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [country, setCountry] = useState("IN");
  const [strategy, setStrategy] = useState("skip");
  const [lawful, setLawful] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [report, setReport] = useState<{ created: number; updated: number; duplicate_skipped: number; failed: number; contacts_created: number; row_errors: { row: number; error: string }[] } | null>(null);
  const { data: countries } = useCountries();
  const toast = useToast();
  const qc = useQueryClient();

  const reset = () => { setFile(null); setRows([]); setHeaders([]); setMapping({}); setReport(null); setProgress(null); setError(null); setLawful(false); };

  const load = async (f: File) => {
    setError(null); setFile(f);
    try {
      let data: Record<string, unknown>[] = [];
      if (/\.xlsx$/i.test(f.name)) {
        const sheet = await readXlsxFile(f);
        const [head, ...body] = sheet;
        const hs = head.map((h) => String(h ?? "").trim());
        data = body.map((r) => Object.fromEntries(hs.map((h, i) => [h, r[i] == null ? "" : String(r[i])])));
      } else {
        const parsed = await new Promise<Papa.ParseResult<Record<string, unknown>>>((res, rej) => Papa.parse(f, { header: true, skipEmptyLines: true, complete: res, error: rej }));
        data = parsed.data;
      }
      if (!data.length) throw new Error("The file has no data rows");
      if (data.length > 20000) throw new Error("Please split files larger than 20,000 rows");
      const hs = Object.keys(data[0]);
      setRows(data); setHeaders(hs); setMapping(autoMap(hs));
    } catch (e) { setError(e); }
  };

  const run = async () => {
    setError(null); setProgress(0);
    const total = { created: 0, updated: 0, duplicate_skipped: 0, failed: 0, contacts_created: 0, row_errors: [] as { row: number; error: string }[] };
    try {
      const size = 500;
      for (let i = 0; i < rows.length; i += size) {
        const r = await api.import({ rows: rows.slice(i, i + size), mapping, default_country: country, dedupe_strategy: strategy, lawful_basis_confirmed: lawful, file_name: file?.name });
        total.created += r.created; total.updated += r.updated; total.duplicate_skipped += r.duplicate_skipped; total.failed += r.failed; total.contacts_created += r.contacts_created;
        total.row_errors.push(...r.row_errors.map((e) => ({ ...e, row: e.row + i })));
        setProgress(Math.round(((i + size) / rows.length) * 100));
      }
      setReport(total);
      qc.invalidateQueries({ queryKey: ["ls", "prospects"] });
      toast({ title: `Imported ${total.created} companies`, tone: "success" });
    } catch (e) { setError(e); } finally { setProgress(null); }
  };

  const mappedCompany = Object.values(mapping).includes("company_name");
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) reset(); onOpenChange(v); }} wide title="Import prospects from CSV or Excel"
      footer={report ? <Button onClick={() => { reset(); onOpenChange(false); }}>Done</Button> :
        <Button onClick={run} disabled={!rows.length || !mappedCompany || !lawful || progress !== null}>{progress !== null && <Spinner />}Import {rows.length ? `${rows.length} rows` : ""}</Button>}>
      <ErrorBanner error={error} />
      {report ? (
        <div className="space-y-2 text-sm">
          <p>{report.created} created · {report.updated} updated · {report.duplicate_skipped} duplicates skipped · {report.failed} failed · {report.contacts_created} contacts</p>
          {report.row_errors.length > 0 && <div className="max-h-60 overflow-auto rounded border p-2 text-xs">{report.row_errors.map((e, i) => <div key={i}>Row {e.row}: {e.error}</div>)}</div>}
        </div>
      ) : !rows.length ? (
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed p-10 text-sm text-muted-foreground hover:bg-muted/40">
          <Upload className="h-6 w-6" />Choose a .csv or .xlsx file
          <input type="file" accept=".csv,.xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} />
        </label>
      ) : (
        <div className="space-y-4">
          <p className="text-sm">{file?.name} · {rows.length} rows</p>
          <div className="grid max-h-72 grid-cols-2 gap-2 overflow-auto rounded border p-2">
            {headers.map((h) => (
              <div key={h} className="flex items-center gap-2 text-xs">
                <span className="w-1/2 truncate" title={h}>{h}</span>
                <NativeSelect className="h-8" value={mapping[h] ?? ""} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })}>
                  <option value="">Ignore</option>{FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </NativeSelect>
              </div>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>Default country (for phone numbers)</Label><NativeSelect value={country} onChange={(e) => setCountry(e.target.value)}>{countries?.map((c) => <option key={c.iso2} value={c.iso2}>{c.name} ({c.phone_code})</option>)}</NativeSelect></div>
            <div><Label>Duplicates</Label><NativeSelect value={strategy} onChange={(e) => setStrategy(e.target.value)}><option value="skip">Skip</option><option value="update">Fill empty fields</option><option value="merge">Merge</option><option value="keep_separate">Keep separate</option></NativeSelect></div>
          </div>
          <Notice>GSTIN, CIN and Udyam numbers are format-checked and stored as <em>user-provided, unverified</em>. Invalid values are skipped, never guessed.</Notice>
          <label className="flex items-start gap-2 text-sm"><Checkbox checked={lawful} onCheckedChange={setLawful} className="mt-0.5" />I confirm my organisation has a lawful basis to store and use this data (e.g. DPDP Act, GDPR) and will honour opt-outs.</label>
          {progress !== null && <Progress value={progress} />}
        </div>
      )}
    </Dialog>
  );
}
