// In AI SalesOS, replace this file with your existing Supabase client import.
import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** False when the site was built without Supabase settings — the app then shows a setup screen instead of a blank page. */
export const supabaseConfigured = !!url && !!anon;

export const supabase = createClient(url || "http://localhost:54321", anon || "public-anon-key");
