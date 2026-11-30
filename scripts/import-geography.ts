/**
 * Bulk geography import — loads every state/city worldwide and every Indian PIN code / locality.
 *
 * Sources (download first; both are openly licensed — check the licence terms yourself):
 *   1. countries+states+cities JSON  — https://github.com/dr5hn/countries-states-cities-database
 *      file: json/countries+states+cities.json   (ODbL-1.0)
 *   2. India Post "All India Pincode Directory" CSV — https://data.gov.in  (Government Open Data Licence – India)
 *      columns include: officename, pincode, officetype, delivery, district, statename, latitude, longitude
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *   node --experimental-strip-types scripts/import-geography.ts --world ./countries+states+cities.json --countries IN,AE,US,GB
 *   node --experimental-strip-types scripts/import-geography.ts --pincodes ./pincode.csv
 *
 * Safe to re-run: rows are upserted on their natural keys.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import Papa from "papaparse";

const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY"); process.exit(1); }
const db = createClient(url, key, { auth: { persistSession: false } });

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; };
const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const title = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).trim();

async function countryId(iso2: string): Promise<string | null> {
  const { data } = await db.from("geographic_countries").select("id").eq("iso2", iso2).maybeSingle();
  return data?.id ?? null;
}

async function importWorld(file: string, only?: string[]) {
  type City = { name: string; latitude: string; longitude: string };
  type State = { name: string; state_code: string; type: string | null; cities: City[] };
  type Country = { iso2: string; iso3: string; name: string; phone_code: string; currency: string; timezones?: { zoneName: string }[]; states: State[] };
  const world = JSON.parse(readFileSync(file, "utf8")) as Country[];
  for (const c of world) {
    if (only && !only.includes(c.iso2)) continue;
    await db.from("geographic_countries").upsert({
      iso2: c.iso2, iso3: c.iso3, name: c.name, phone_code: `+${c.phone_code.replace(/^\+/, "")}`, currency: c.currency,
      default_timezone: c.timezones?.[0]?.zoneName ?? null,
    }, { onConflict: "iso2", ignoreDuplicates: true });
    const cid = await countryId(c.iso2);
    if (!cid) continue;
    const typeMap = (t: string | null) => {
      const s = (t ?? "").toLowerCase();
      if (s.includes("union territory")) return "union_territory";
      if (s.includes("emirate")) return "emirate";
      if (s.includes("province")) return "province";
      if (s.includes("territory")) return "territory";
      if (s.includes("county")) return "county";
      if (s.includes("region")) return "region";
      return s.includes("state") || !s ? "state" : "other";
    };
    for (const batch of chunk(c.states, 200)) {
      await db.from("geographic_states").upsert(batch.map((s) => ({ country_id: cid, code: `${c.iso2}-${s.state_code}`, name: s.name, type: typeMap(s.type) })), { onConflict: "country_id,name" });
    }
    const { data: states } = await db.from("geographic_states").select("id, name").eq("country_id", cid);
    const sid = new Map(states?.map((s) => [s.name, s.id]));
    const cities = c.states.flatMap((s) => s.cities.map((ci) => ({ country_id: cid, state_id: sid.get(s.name) ?? null, name: ci.name, latitude: Number(ci.latitude) || null, longitude: Number(ci.longitude) || null })));
    for (const batch of chunk(cities, 1000)) {
      const { error } = await db.from("geographic_cities").upsert(batch, { onConflict: "country_id,state_id,name", ignoreDuplicates: true });
      if (error) console.error(c.iso2, error.message);
    }
    console.log(`${c.iso2}: ${c.states.length} states, ${cities.length} cities`);
  }
}

async function importPincodes(file: string) {
  const cid = await countryId("IN");
  if (!cid) throw new Error("India missing — apply migrations first");
  const parsed = Papa.parse<Record<string, string>>(readFileSync(file, "utf8"), { header: true, skipEmptyLines: true });
  const { data: states } = await db.from("geographic_states").select("id, name").eq("country_id", cid);
  const stateByName = new Map(states?.map((s) => [s.name.toLowerCase(), s.id]));
  const alias: Record<string, string> = { "the dadra and nagar haveli and daman and diu": "dadra and nagar haveli and daman and diu", "andaman & nicobar islands": "andaman and nicobar islands", "jammu & kashmir": "jammu and kashmir" };

  const rows = parsed.data.map((r) => {
    const st = (r.statename ?? r.StateName ?? "").toLowerCase().trim();
    return {
      country_id: cid,
      state_id: stateByName.get(alias[st] ?? st) ?? null,
      name: title((r.officename ?? r.OfficeName ?? "").replace(/\s+(B\.?O|S\.?O|H\.?O)\.?$/i, "")),
      district: title(r.district ?? r.District ?? ""),
      postal_code: String(r.pincode ?? r.Pincode ?? "").trim(),
      locality_type: "general",
    };
  }).filter((r) => /^[1-9]\d{5}$/.test(r.postal_code) && r.name);

  // City rows from districts (so every district is searchable as a city-level filter)
  const districts = [...new Map(rows.filter((r) => r.state_id && r.district).map((r) => [`${r.state_id}|${r.district}`, r])).values()];
  for (const batch of chunk(districts.map((d) => ({ country_id: cid, state_id: d.state_id, name: d.district, district: d.district })), 1000)) {
    await db.from("geographic_cities").upsert(batch, { onConflict: "country_id,state_id,name", ignoreDuplicates: true });
  }
  let n = 0;
  for (const batch of chunk(rows, 1000)) {
    const { error } = await db.from("geographic_localities").upsert(batch, { onConflict: "country_id,postal_code,name", ignoreDuplicates: true });
    if (error) console.error(error.message); else n += batch.length;
  }
  console.log(`India: ${districts.length} districts, ${n} PIN-code localities`);
}

const world = arg("--world"), pins = arg("--pincodes");
const only = arg("--countries")?.split(",").map((s) => s.trim().toUpperCase());
if (world) await importWorld(world, only);
if (pins) await importPincodes(pins);
if (!world && !pins) console.log("Nothing to do. Pass --world <file> and/or --pincodes <file>.");
