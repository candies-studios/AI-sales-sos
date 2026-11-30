// In AI SalesOS, replace this file with your existing Supabase client import.
import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
if (!url || !anon) console.warn("VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set — see .env.example");

export const supabase = createClient(url ?? "http://localhost:54321", anon ?? "public-anon-key");
