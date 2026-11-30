// Organization context for the module. In AI SalesOS, pass your app's current org id via <LeadSourcingProvider orgId=...>.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { supabase } from "@/lib/supabase";
import { setApiOrg } from "./api";

interface Ctx { orgId: string | null; role: string | null; isPlatformAdmin: boolean; userId: string | null; loading: boolean }
const LeadSourcingCtx = createContext<Ctx>({ orgId: null, role: null, isPlatformAdmin: false, userId: null, loading: true });

export function LeadSourcingProvider({ orgId: forcedOrg, children }: { orgId?: string | null; children: ReactNode }) {
  const [state, setState] = useState<Ctx>({ orgId: forcedOrg ?? null, role: null, isPlatformAdmin: false, userId: null, loading: true });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data: u } = await supabase.auth.getUser();
      const userId = u.user?.id ?? null;
      if (!userId) { if (!cancelled) setState((s) => ({ ...s, loading: false })); return; }
      let q = supabase.from("organization_members").select("organization_id, role").eq("user_id", userId);
      if (forcedOrg) q = q.eq("organization_id", forcedOrg);
      const [{ data: m }, { data: pa }] = await Promise.all([q.limit(1).maybeSingle(), supabase.from("platform_admins").select("user_id").eq("user_id", userId).maybeSingle()]);
      if (cancelled) return;
      const orgId = forcedOrg ?? m?.organization_id ?? null;
      setApiOrg(orgId);
      setState({ orgId, role: m?.role ?? null, isPlatformAdmin: !!pa, userId, loading: false });
    })();
    return () => { cancelled = true; };
  }, [forcedOrg]);

  return <LeadSourcingCtx.Provider value={state}>{children}</LeadSourcingCtx.Provider>;
}

export const useLeadSourcing = () => useContext(LeadSourcingCtx);
