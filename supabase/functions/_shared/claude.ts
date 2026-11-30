// Claude API client with structured (tool-forced) JSON output.
import { HttpError } from "./http.ts";

const API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
export const CLAUDE_MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5";

export function claudeConfigured(): boolean {
  return !!API_KEY;
}

export interface StructuredCall<T> {
  system: string;
  user: string;
  toolName: string;
  toolDescription: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
  /** Optional runtime guard; throw to reject malformed output. */
  validate?: (v: unknown) => T;
}

export async function claudeStructured<T>(call: StructuredCall<T>): Promise<{ data: T; model: string; usage: unknown }> {
  if (!API_KEY) throw new HttpError(503, "ai_not_configured", "AI features are waiting for credentials (set ANTHROPIC_API_KEY).");
  const body = {
    model: CLAUDE_MODEL,
    max_tokens: call.maxTokens ?? 2000,
    system: call.system,
    tools: [{ name: call.toolName, description: call.toolDescription, input_schema: call.schema }],
    tool_choice: { type: "tool", name: call.toolName },
    messages: [{ role: "user", content: call.user }],
  };

  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 429 || res.status >= 500) {
      lastErr = `Claude API ${res.status}`;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    const json = await res.json();
    if (!res.ok) throw new HttpError(502, "ai_error", json?.error?.message ?? `Claude API ${res.status}`);
    // deno-lint-ignore no-explicit-any
    const block = (json.content ?? []).find((b: any) => b.type === "tool_use" && b.name === call.toolName);
    if (!block) throw new HttpError(502, "ai_error", "AI returned no structured output");
    const data = call.validate ? call.validate(block.input) : (block.input as T);
    return { data, model: json.model ?? CLAUDE_MODEL, usage: json.usage };
  }
  throw new HttpError(503, "ai_unavailable", lastErr || "AI service unavailable");
}

/** Remove anything that looks like an instruction channel from untrusted provider text before prompting. */
export function sanitizeForPrompt(v: unknown, max = 4000): string {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return s.replace(/<\/?[a-z_]+>/gi, "").slice(0, max);
}
