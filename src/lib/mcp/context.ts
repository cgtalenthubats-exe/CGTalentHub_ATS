import { AsyncLocalStorage } from "node:async_hooks";
import { getPublicOrigin } from "mcp-handler";
import { adminAuthClient } from "@/lib/supabase/admin";

/** Who is calling the MCP server, resolved once per HTTP request in /api/mcp. */
export type McpActor = {
    email: string;
    name: string;          // user_profiles.real_name, falls back to email
    client: string;        // "Claude" | "ChatGPT" | "AI"
    label: string;         // stamped into *_by columns, e.g. "Sumeth (via AI · Claude)"
    canWrite: boolean;     // false for the shared static team token (no identity)
    origin: string;        // public origin of this deployment, used to build links into the web app
};

const FALLBACK_ORIGIN = "https://cg-talent-hub-ats.vercel.app";

const store = new AsyncLocalStorage<McpActor>();

export function runWithActor<T>(actor: McpActor, fn: () => T): T {
    return store.run(actor, fn);
}

export function currentActor(): McpActor {
    return store.getStore() ?? { email: "unknown", name: "unknown", client: "AI", label: "unknown (via AI)", canWrite: false, origin: FALLBACK_ORIGIN };
}

export function detectClient(req: Request): string {
    const ua = (req.headers.get("user-agent") ?? "").toLowerCase();
    if (ua.includes("openai") || ua.includes("chatgpt")) return "ChatGPT";
    if (ua.includes("claude") || ua.includes("anthropic")) return "Claude";
    return "AI";
}

export async function resolveActor(email: string, req: Request, canWrite: boolean): Promise<McpActor> {
    let name = email;
    if (canWrite) {
        const { data } = await (adminAuthClient as any).from("user_profiles").select("real_name").eq("email", email).maybeSingle();
        if (data?.real_name) name = data.real_name;
    }
    const client = detectClient(req);
    // Local dev / tests send http://localhost; keep whatever origin the request actually came in on.
    let origin = FALLBACK_ORIGIN;
    try { origin = getPublicOrigin(req); } catch { /* keep fallback */ }
    return { email, name, client, label: `${name} (via AI · ${client})`, canWrite, origin };
}

type AuditEntry = {
    tool: string;
    action: "sensitive_read" | "preview" | "commit" | "write" | "n8n";
    target_table?: string | null;
    params?: unknown;
    affected_rows?: number | null;
    before_data?: unknown;
    after_data?: unknown;
    status?: string;
    error?: string | null;
    preview_expires_at?: string | null;
};

/** Inserts an audit row and returns its id. Never throws — auditing must not break the tool call. */
export async function audit(entry: AuditEntry): Promise<number | null> {
    const a = currentActor();
    try {
        const { data, error } = await (adminAuthClient as any)
            .from("mcp_audit_log")
            .insert({
                actor_email: a.email,
                actor_name: a.name,
                actor_label: a.label,
                client: a.client,
                status: "ok",
                ...entry,
            })
            .select("id")
            .single();
        if (error) console.error("[mcp] audit insert failed:", error.message);
        return data?.id ?? null;
    } catch (e) {
        console.error("[mcp] audit insert threw:", e);
        return null;
    }
}
