import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useLeadSourcing } from "./context";

const STALE = 1000 * 60 * 30;

export interface Country { iso2: string; name: string; phone_code: string; currency: string | null; is_priority: boolean; sort_order: number }
export interface Industry { id: string; name: string; slug: string; parent_id: string | null; organization_id: string | null }

export function useCountries() {
  return useQuery({
    queryKey: ["ls", "countries"], staleTime: STALE,
    queryFn: async () => {
      const { data, error } = await supabase.from("geographic_countries").select("iso2, name, phone_code, currency, is_priority, sort_order").eq("is_enabled", true).order("sort_order").order("name");
      if (error) throw error;
      return data as Country[];
    },
  });
}

export function useStates(iso2?: string) {
  return useQuery({
    queryKey: ["ls", "states", iso2], enabled: !!iso2, staleTime: STALE,
    queryFn: async () => {
      const { data, error } = await supabase.from("geographic_states").select("id, name, type, geographic_countries!inner(iso2)").eq("geographic_countries.iso2", iso2!).order("name");
      if (error) throw error;
      return data as { id: string; name: string; type: string }[];
    },
  });
}

export function useCities(iso2?: string, stateId?: string, search?: string) {
  return useQuery({
    queryKey: ["ls", "cities", iso2, stateId, search], enabled: !!iso2, staleTime: STALE,
    queryFn: async () => {
      let q = supabase.from("geographic_cities").select("id, name, district, is_priority, metro_region, state_id, geographic_countries!inner(iso2)").eq("geographic_countries.iso2", iso2!);
      if (stateId) q = q.eq("state_id", stateId);
      if (search) q = q.ilike("name", `%${search}%`);
      const { data, error } = await q.order("is_priority", { ascending: false }).order("name").limit(200);
      if (error) throw error;
      return data as { id: string; name: string; district: string | null; is_priority: boolean; metro_region: string | null; state_id: string | null }[];
    },
  });
}

export function useLocalities(cityId?: string) {
  return useQuery({
    queryKey: ["ls", "localities", cityId], enabled: !!cityId, staleTime: STALE,
    queryFn: async () => {
      const { data, error } = await supabase.from("geographic_localities").select("id, name, postal_code, locality_type").eq("city_id", cityId!).order("name").limit(500);
      if (error) throw error;
      return data as { id: string; name: string; postal_code: string | null; locality_type: string }[];
    },
  });
}

export function useIndustries() {
  return useQuery({
    queryKey: ["ls", "industries"], staleTime: STALE,
    queryFn: async () => {
      const { data, error } = await supabase.from("industries").select("id, name, slug, parent_id, organization_id").order("sort_order").order("name");
      if (error) throw error;
      const all = data as Industry[];
      const top = all.filter((i) => !i.parent_id);
      return { all, top, children: (parentId: string) => all.filter((i) => i.parent_id === parentId) };
    },
  });
}

export function useCredits() {
  const { orgId } = useLeadSourcing();
  return useQuery({
    queryKey: ["ls", "credits", orgId], enabled: !!orgId, refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("sourcing_credits").select("balance, purchased_balance, monthly_allocation, period_end, low_balance_threshold, sourcing_plans(key, name, features, max_bulk_job_size)").eq("organization_id", orgId!).maybeSingle();
      if (error) throw error;
      return data as null | { balance: number; purchased_balance: number; monthly_allocation: number; period_end: string; low_balance_threshold: number; sourcing_plans: { key: string; name: string; features: Record<string, unknown>; max_bulk_job_size: number } | null };
    },
  });
}

export function useCampaigns() {
  const { orgId } = useLeadSourcing();
  return useQuery({
    queryKey: ["ls", "campaigns", orgId], enabled: !!orgId,
    queryFn: async () => {
      const { data, error } = await supabase.from("sourcing_campaigns").select("*").eq("organization_id", orgId!).neq("status", "archived").order("created_at", { ascending: false });
      if (error) throw error;
      return data as { id: string; name: string; description: string | null; target_service: string | null; status: string; created_at: string; saved_search_id: string | null }[];
    },
  });
}
