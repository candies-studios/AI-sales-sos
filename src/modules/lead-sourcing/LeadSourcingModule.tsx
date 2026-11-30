// Mount inside your existing router, e.g. <Route path="/lead-sourcing/*" element={<LeadSourcingModule orgId={currentOrg.id} />} />
import { lazy, Suspense } from "react";
import { NavLink, Navigate, Route, Routes } from "react-router-dom";
import { BarChart3, Bookmark, Building2, Coins, Database, LayoutDashboard, Layers, Megaphone, Plug, Shield, ShieldCheck, Sparkles, Users } from "lucide-react";
import { Spinner } from "@/components/ui";
import { cn, fmtNumber } from "@/lib/utils";
import { LeadSourcingProvider, useLeadSourcing } from "./context";
import { useCredits } from "./hooks";
import { ToastProvider } from "./components/shared";

const Overview = lazy(() => import("./pages/Overview"));
const FindProspects = lazy(() => import("./pages/FindProspects"));
const ProspectDatabase = lazy(() => import("./pages/ProspectDatabase"));
const CompanyProfile = lazy(() => import("./pages/CompanyProfile"));
const SavedSearches = lazy(() => import("./pages/SavedSearches"));
const Campaigns = lazy(() => import("./pages/Campaigns"));
const Jobs = lazy(() => import("./pages/Jobs"));
const Enrichment = lazy(() => import("./pages/Enrichment"));
const Verification = lazy(() => import("./pages/Verification"));
const Credits = lazy(() => import("./pages/Credits"));
const Integrations = lazy(() => import("./pages/Integrations"));
const AdminConsole = lazy(() => import("./pages/AdminConsole"));

const NAV = [
  { to: "overview", label: "Overview", icon: LayoutDashboard },
  { to: "companies", label: "Find Prospects", icon: Building2 },
  { to: "decision-makers", label: "Decision Makers", icon: Users },
  { to: "database", label: "Prospect Database", icon: Database },
  { to: "saved", label: "Saved Searches", icon: Bookmark },
  { to: "campaigns", label: "Sourcing Campaigns", icon: Megaphone },
  { to: "jobs", label: "Sourcing Jobs", icon: Layers },
  { to: "enrichment", label: "AI Enrichment", icon: Sparkles },
  { to: "verification", label: "Verification", icon: ShieldCheck },
  { to: "credits", label: "Usage & Credits", icon: Coins },
  { to: "integrations", label: "Integrations", icon: Plug },
];

function Shell() {
  const { orgId, loading, isPlatformAdmin } = useLeadSourcing();
  const credits = useCredits();
  if (loading) return <div className="p-10 text-center"><Spinner /></div>;
  if (!orgId) return <div className="p-10 text-center text-sm text-muted-foreground">You are not a member of any organisation yet.</div>;
  const bal = credits.data ? credits.data.balance + credits.data.purchased_balance : null;

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-60 shrink-0 border-r bg-muted/20 md:block">
        <div className="flex items-center gap-2 px-4 py-4 text-sm font-semibold"><BarChart3 className="h-4 w-4 text-primary" />Lead Sourcing</div>
        <nav className="space-y-0.5 px-2" aria-label="Lead sourcing">
          {[...NAV, ...(isPlatformAdmin ? [{ to: "admin", label: "Super Admin", icon: Shield }] : [])].map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => cn("flex items-center gap-2 rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground", isActive && "bg-accent font-medium text-foreground")}>
              <n.icon className="h-4 w-4" />{n.label}
            </NavLink>
          ))}
        </nav>
        {bal != null && <div className="m-3 rounded-md border bg-background p-3 text-xs"><p className="text-muted-foreground">Credits available</p><p className="text-lg font-semibold tabular-nums">{fmtNumber(bal)}</p></div>}
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-6">
        <nav className="mb-4 flex gap-1 overflow-x-auto md:hidden">{NAV.map((n) => <NavLink key={n.to} to={n.to} className={({ isActive }) => cn("whitespace-nowrap rounded-md px-2 py-1 text-xs", isActive ? "bg-accent font-medium" : "text-muted-foreground")}>{n.label}</NavLink>)}</nav>
        <Suspense fallback={<div className="p-10 text-center"><Spinner /></div>}>
          <Routes>
            <Route index element={<Navigate to="overview" replace />} />
            <Route path="overview" element={<Overview />} />
            <Route path="companies" element={<FindProspects mode="company" />} />
            <Route path="decision-makers" element={<FindProspects mode="contact" />} />
            <Route path="database" element={<ProspectDatabase />} />
            <Route path="company/:id" element={<CompanyProfile />} />
            <Route path="saved" element={<SavedSearches />} />
            <Route path="campaigns" element={<Campaigns />} />
            <Route path="jobs" element={<Jobs />} />
            <Route path="enrichment" element={<Enrichment />} />
            <Route path="verification" element={<Verification />} />
            <Route path="credits" element={<Credits />} />
            <Route path="integrations" element={<Integrations />} />
            <Route path="admin" element={<AdminConsole />} />
            <Route path="*" element={<Navigate to="overview" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}

export default function LeadSourcingModule({ orgId }: { orgId?: string | null }) {
  return (
    <LeadSourcingProvider orgId={orgId}>
      <ToastProvider><Shell /></ToastProvider>
    </LeadSourcingProvider>
  );
}
