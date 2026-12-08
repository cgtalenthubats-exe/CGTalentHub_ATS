import { createMcpHandler, getPublicOrigin } from "mcp-handler";
import { tools } from "@/lib/mcp/tools";
import { writeTools } from "@/lib/mcp/write-tools";
import { authenticateMcp } from "@/lib/mcp/auth";
import { resolveActor, runWithActor } from "@/lib/mcp/context";
import { SERVER_INSTRUCTIONS } from "@/lib/mcp/guide";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const mcp = createMcpHandler(
    (server: any) => {
        for (const t of [...tools, ...writeTools]) {
            server.registerTool(t.name, { ...(t.config as any), annotations: t.annotations }, t.handler as any);
        }
    },
    { instructions: SERVER_INSTRUCTIONS, serverInfo: { name: "cgats", version: "0.3.0" } } as any,
);

async function logToolCall(req: Request, who: string) {
    try {
        if (req.method !== "POST") return;
        const body = await req.clone().json();
        const calls = Array.isArray(body) ? body : [body];
        for (const c of calls) {
            if (c?.method === "tools/call") console.log(`[mcp] ${who} -> ${c.params?.name}`);
        }
    } catch {
        // logging must never break a request
    }
}

async function handler(req: Request) {
    const auth = await authenticateMcp(req);
    if (!auth.ok) {
        // Per the MCP auth spec: point clients at the protected-resource metadata so they can start OAuth.
        const metadata = `${getPublicOrigin(req)}/.well-known/oauth-protected-resource`;
        return new Response(auth.message, {
            status: auth.status,
            headers: { "WWW-Authenticate": `Bearer resource_metadata="${metadata}"` },
        });
    }
    await logToolCall(req, auth.who);
    // The shared static token has no person behind it → read-only. OAuth users can write (stamped with their name).
    // Local testing only: let the static token act as a real user (never active in production builds).
    const devAs = process.env.NODE_ENV === "development" && auth.who === "static-token" ? process.env.MCP_DEV_AS_EMAIL : undefined;
    const actor = devAs
        ? await resolveActor(devAs, req, true)
        : await resolveActor(auth.who, req, auth.who !== "static-token");
    return runWithActor(actor, () => mcp(req));
}

export { handler as GET, handler as POST, handler as DELETE };
