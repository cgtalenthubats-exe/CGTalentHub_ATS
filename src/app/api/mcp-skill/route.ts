import JSZip from "jszip";
import { createClient } from "@/lib/supabase/server";
import { isWhitelisted } from "@/lib/mcp/auth";
import { SKILL_FOLDER, SKILL_MD } from "@/lib/mcp/skill";

export const dynamic = "force-dynamic";

/** Download the Claude Skill zip (logged-in, whitelisted users only — /api is outside the auth middleware). */
export async function GET() {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user?.email || !(await isWhitelisted(user.email))) {
        return new Response("Unauthorized", { status: 401 });
    }

    const zip = new JSZip();
    zip.folder(SKILL_FOLDER)!.file("SKILL.md", SKILL_MD);
    const body = await zip.generateAsync({ type: "uint8array" });

    return new Response(body as any, {
        headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${SKILL_FOLDER}.zip"`,
        },
    });
}
