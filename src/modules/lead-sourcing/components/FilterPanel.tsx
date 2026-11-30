import { useMemo, useState } from "react";
import { MapPin, Plus, X } from "lucide-react";
import { Badge, Button, Checkbox, Input, Label, NativeSelect } from "@/components/ui";
import { DECISION_MAKER_TITLES, EMPLOYEE_RANGES, type LocationFilter, type SearchFilters } from "@shared/types.ts";
import { useCities, useCountries, useIndustries, useLocalities, useStates } from "../hooks";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="space-y-2 border-b pb-4 last:border-0"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>{children}</div>;
}

function Chips({ values, onRemove }: { values: string[]; onRemove: (v: string) => void }) {
  if (!values.length) return null;
  return <div className="flex flex-wrap gap-1">{values.map((v) => <Badge key={v} variant="secondary" className="pr-0.5">{v}<button aria-label={`Remove ${v}`} onClick={() => onRemove(v)} className="rounded p-0.5 hover:bg-background"><X className="h-3 w-3" /></button></Badge>)}</div>;
}

function TagInput({ placeholder, values, onChange, suggestions }: { placeholder: string; values: string[]; onChange: (v: string[]) => void; suggestions?: readonly string[] }) {
  const [text, setText] = useState("");
  const add = (v: string) => { const t = v.trim(); if (t && !values.includes(t)) onChange([...values, t]); setText(""); };
  const listId = useMemo(() => `dl-${Math.random().toString(36).slice(2)}`, []);
  return (
    <div className="space-y-1.5">
      <Input placeholder={placeholder} value={text} list={suggestions ? listId : undefined}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(text); } }} onBlur={() => text && add(text)} />
      {suggestions && <datalist id={listId}>{suggestions.map((s) => <option key={s} value={s} />)}</datalist>}
      <Chips values={values} onRemove={(v) => onChange(values.filter((x) => x !== v))} />
    </div>
  );
}

function LocationAdder({ onAdd }: { onAdd: (l: LocationFilter) => void }) {
  const { data: countries } = useCountries();
  const [iso, setIso] = useState("IN");
  const [stateId, setStateId] = useState("");
  const [cityId, setCityId] = useState("");
  const [locality, setLocality] = useState("");
  const [pin, setPin] = useState("");
  const { data: states } = useStates(iso);
  const { data: cities } = useCities(iso, stateId || undefined);
  const { data: localities } = useLocalities(cityId || undefined);
  const stateName = states?.find((s) => s.id === stateId)?.name;
  const city = cities?.find((c) => c.id === cityId);
  const priority = (countries ?? []).filter((c) => c.is_priority);
  const others = (countries ?? []).filter((c) => !c.is_priority);

  return (
    <div className="space-y-2 rounded-md border bg-muted/30 p-2">
      <NativeSelect aria-label="Country" value={iso} onChange={(e) => { setIso(e.target.value); setStateId(""); setCityId(""); }}>
        <optgroup label="Primary markets">{priority.map((c) => <option key={c.iso2} value={c.iso2}>{c.name} ({c.phone_code})</option>)}</optgroup>
        <optgroup label="Other countries">{others.map((c) => <option key={c.iso2} value={c.iso2}>{c.name}</option>)}</optgroup>
      </NativeSelect>
      <NativeSelect aria-label="State" value={stateId} onChange={(e) => { setStateId(e.target.value); setCityId(""); }}>
        <option value="">Any state / UT / region</option>
        {states?.map((s) => <option key={s.id} value={s.id}>{s.name}{s.type === "union_territory" ? " (UT)" : ""}</option>)}
      </NativeSelect>
      <NativeSelect aria-label="City" value={cityId} onChange={(e) => setCityId(e.target.value)}>
        <option value="">Any city</option>
        {cities?.map((c) => <option key={c.id} value={c.id}>{c.is_priority ? "★ " : ""}{c.name}{c.metro_region ? ` · ${c.metro_region}` : ""}</option>)}
      </NativeSelect>
      {iso === "IN" && (
        <div className="grid grid-cols-2 gap-2">
          <Input aria-label="Locality" placeholder="Locality / industrial area" value={locality} list="ls-localities" onChange={(e) => {
            setLocality(e.target.value);
            const hit = localities?.find((l) => l.name === e.target.value);
            if (hit?.postal_code) setPin(hit.postal_code);
          }} />
          <datalist id="ls-localities">{localities?.map((l) => <option key={l.id} value={l.name}>{l.postal_code} · {l.locality_type.replace("_", " ")}</option>)}</datalist>
          <Input aria-label="PIN code" placeholder="PIN code" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
        </div>
      )}
      <Button size="sm" variant="outline" className="w-full" onClick={() => {
        onAdd({ country_iso2: iso, state: stateName, city: city?.name, district: city?.district ?? undefined, locality: locality || undefined, postal_code: pin || undefined });
        setLocality(""); setPin("");
      }}><Plus className="h-3.5 w-3.5" />Add location</Button>
    </div>
  );
}

export function FilterPanel({ value, onChange, mode }: { value: SearchFilters; onChange: (f: SearchFilters) => void; mode: "company" | "contact" }) {
  const { data: ind } = useIndustries();
  const set = <K extends keyof SearchFilters>(k: K, v: SearchFilters[K]) => onChange({ ...value, [k]: Array.isArray(v) && !v.length ? undefined : v || undefined });
  const selectedTop = ind?.top.filter((t) => value.industries?.includes(t.name)) ?? [];
  const subOptions = selectedTop.flatMap((t) => ind!.children(t.id));
  const toggle = (k: "industries" | "sub_industries" | "employee_ranges", v: string) => {
    const cur = (value[k] as string[] | undefined) ?? [];
    set(k, (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]) as never);
  };

  return (
    <div className="space-y-4 text-sm">
      <Section title="Location">
        {value.locations?.map((l, i) => (
          <div key={i} className="flex items-center justify-between rounded-md border px-2 py-1.5">
            <span className="flex items-center gap-1.5 text-xs"><MapPin className="h-3.5 w-3.5 text-muted-foreground" />{[l.locality, l.postal_code, l.city, l.state, l.country_iso2].filter(Boolean).join(", ")}</span>
            <button aria-label="Remove location" onClick={() => set("locations", value.locations!.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        <LocationAdder onAdd={(l) => set("locations", [...(value.locations ?? []), l])} />
        <p className="text-[11px] text-muted-foreground">Add several locations to search multiple cities or countries at once.</p>
      </Section>

      <Section title="Industry">
        <div className="max-h-44 space-y-1 overflow-auto pr-1">
          {ind?.top.map((t) => (
            <label key={t.id} className="flex items-center gap-2 text-sm"><Checkbox checked={value.industries?.includes(t.name)} onCheckedChange={() => toggle("industries", t.name)} />{t.name}{t.organization_id && <Badge variant="outline">custom</Badge>}</label>
          ))}
        </div>
        {subOptions.length > 0 && (
          <div className="space-y-1 rounded-md border p-2">
            <Label>Sub-industry</Label>
            <div className="flex flex-wrap gap-1">
              {subOptions.map((s) => (
                <button key={s.id} onClick={() => toggle("sub_industries", s.name)}>
                  <Badge variant={value.sub_industries?.includes(s.name) ? "default" : "outline"}>{s.name}</Badge>
                </button>
              ))}
            </div>
          </div>
        )}
      </Section>

      <Section title={mode === "contact" ? "Decision-maker" : "Decision-maker (for contact discovery)"}>
        <TagInput placeholder="e.g. Founder, Marketing Head…" values={value.designations ?? []} onChange={(v) => set("designations", v)} suggestions={DECISION_MAKER_TITLES} />
      </Section>

      <Section title="Company">
        <div><Label>Company name</Label><Input value={value.company_name ?? ""} onChange={(e) => set("company_name", e.target.value)} /></div>
        <div><Label>Website / domain</Label><Input placeholder="example.com" value={value.website ?? ""} onChange={(e) => set("website", e.target.value)} /></div>
        <div><Label>Keywords</Label><TagInput placeholder="e.g. solar EPC, CBSE school" values={value.keywords ?? []} onChange={(v) => set("keywords", v)} /></div>
        <div>
          <Label>Business model</Label>
          <NativeSelect value={value.market_type ?? ""} onChange={(e) => set("market_type", (e.target.value || undefined) as SearchFilters["market_type"])}>
            <option value="">Any</option><option value="b2b">B2B</option><option value="b2c">B2C</option><option value="b2b2c">B2B2C</option>
          </NativeSelect>
        </div>
        <div>
          <Label>Employees</Label>
          <div className="mt-1 grid grid-cols-2 gap-1">{EMPLOYEE_RANGES.map((r) => <label key={r} className="flex items-center gap-2 text-xs"><Checkbox checked={value.employee_ranges?.includes(r)} onCheckedChange={() => toggle("employee_ranges", r)} />{r}</label>)}</div>
        </div>
      </Section>

      <Section title="Contact availability">
        {([["require_website", "Website available"], ["require_phone", "Business phone available"], ["require_email", "Business email available"], ["require_decision_maker", "Decision-maker identified"]] as const).map(([k, label]) => (
          <label key={k} className="flex items-center gap-2"><Checkbox checked={!!value[k]} onCheckedChange={(v) => set(k, v || undefined)} />{label}</label>
        ))}
      </Section>

      <Section title="What do you sell? (for AI relevance)">
        <Input placeholder="e.g. Digital marketing for real estate" value={value.target_service ?? ""} onChange={(e) => set("target_service", e.target.value)} />
      </Section>
    </div>
  );
}
