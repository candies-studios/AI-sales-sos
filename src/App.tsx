// Standalone dev shell. In AI SalesOS you only mount <LeadSourcingModule /> inside your existing router & auth.
import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { supabase, supabaseConfigured } from "@/lib/supabase";
import { Button, Card, Input, Label, Spinner } from "@/components/ui";
import { LeadSourcingModule } from "@/modules/lead-sourcing";

export default function App() {
  if (!supabaseConfigured) return <SetupNeeded />;
  return <AuthedApp />;
}

function AuthedApp() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  if (session === undefined) return <div className="p-10 text-center"><Spinner /></div>;
  if (!session) return <SignIn />;
  return (
    <Routes>
      <Route path="/lead-sourcing/*" element={<LeadSourcingModule />} />
      <Route path="*" element={<Navigate to="/lead-sourcing" replace />} />
    </Routes>
  );
}

function SignIn() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm space-y-3 p-6">
        <h1 className="text-lg font-semibold">AI SalesOS · Lead Sourcing</h1>
        <div><Label>Email</Label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div><Label>Password</Label><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button className="w-full" onClick={async () => { const { error } = await supabase.auth.signInWithPassword({ email, password }); setError(error?.message ?? null); }}>Sign in</Button>
      </Card>
    </div>
  );
}

function SetupNeeded() {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-lg space-y-3 p-6 text-sm">
        <h1 className="text-lg font-semibold">AI SalesOS · Lead Sourcing</h1>
        <p>This build has no Supabase connection settings, so the app can't start yet.</p>
        <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>In GitHub, open <b>Settings → Secrets and variables → Actions</b>.</li>
          <li>Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> (Supabase → Project Settings → API).</li>
          <li>Re-run the <b>Deploy to GitHub Pages</b> workflow.</li>
        </ol>
      </Card>
    </div>
  );
}
