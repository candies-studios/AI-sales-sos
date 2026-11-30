// GET|POST /ls-providers — provider readiness for the Integrations page (no secrets returned).
import { getUser } from "../_shared/context.ts";
import { claudeConfigured, CLAUDE_MODEL } from "../_shared/claude.ts";
import { CRM } from "../_shared/crm-mapping.ts";
import { handler, json } from "../_shared/http.ts";
import { providerStatuses } from "../_shared/providers/registry.ts";

Deno.serve(handler(async (req) => {
  await getUser(req);
  return json(req, {
    providers: await providerStatuses(),
    ai: { configured: claudeConfigured(), model: CLAUDE_MODEL, waiting_for: claudeConfigured() ? null : "Secret ANTHROPIC_API_KEY not set" },
    crm: { configured: !!CRM.leadsTable, waiting_for: CRM.leadsTable ? null : "Secret CRM_LEADS_TABLE not set (see _shared/crm-mapping.ts)" },
    worker: { configured: !!Deno.env.get("LS_WORKER_SECRET"), waiting_for: Deno.env.get("LS_WORKER_SECRET") ? null : "Secret LS_WORKER_SECRET not set" },
  });
}));
