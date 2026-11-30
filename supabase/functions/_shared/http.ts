// HTTP helpers shared by all Edge Functions.

const ALLOWED_ORIGINS = (Deno.env.get("LS_ALLOWED_ORIGINS") ?? "*").split(",").map((s) => s.trim());

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const allow = ALLOWED_ORIGINS.includes("*") ? "*" : ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-organization-id, idempotency-key",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Vary": "Origin",
  };
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

/** Wrap a handler with CORS, JSON parsing and uniform error responses. */
export function handler(fn: (req: Request, body: Record<string, unknown>) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
    try {
      let body: Record<string, unknown> = {};
      if (req.method === "POST") {
        const text = await req.text();
        if (text.length > 5_000_000) throw new HttpError(413, "payload_too_large", "Request body too large");
        body = text ? JSON.parse(text) : {};
      }
      return await fn(req, body);
    } catch (e) {
      if (e instanceof HttpError) return json(req, { error: e.code, message: e.message, details: e.details }, e.status);
      if (e instanceof SyntaxError) return json(req, { error: "bad_json", message: "Invalid JSON body" }, 400);
      console.error("Unhandled error", e);
      return json(req, { error: "internal_error", message: "Something went wrong. The error has been logged." }, 500);
    }
  };
}

export function requireString(body: Record<string, unknown>, key: string, max = 500): string {
  const v = body[key];
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new HttpError(400, "invalid_input", `${key} is required`);
  return v.trim();
}

export function optionalUuid(body: Record<string, unknown>, key: string): string | undefined {
  const v = body[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !/^[0-9a-f-]{36}$/i.test(v)) throw new HttpError(400, "invalid_input", `${key} must be a UUID`);
  return v;
}

export function requireUuid(body: Record<string, unknown>, key: string): string {
  const v = optionalUuid(body, key);
  if (!v) throw new HttpError(400, "invalid_input", `${key} is required`);
  return v;
}

export function uuidList(body: Record<string, unknown>, key: string, max = 500): string[] {
  const v = body[key];
  if (!Array.isArray(v) || !v.length) throw new HttpError(400, "invalid_input", `${key} must be a non-empty array`);
  if (v.length > max) throw new HttpError(400, "invalid_input", `${key} accepts at most ${max} ids`);
  for (const id of v) if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "invalid_input", `${key} must contain UUIDs`);
  return v as string[];
}
