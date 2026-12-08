import { z } from "zod";
import { adminAuthClient } from "@/lib/supabase/admin";
import { normalizeEmail, normalizeLinkedIn, normalizeName } from "@/lib/candidate-utils";
import { createJobRequisition, updateJobRequisition, deleteJobRequisition } from "@/app/actions/requisitions";
import { audit, currentActor } from "./context";
import { ok, fail } from "./tools";

// MCP v1.5 write tools. Every tool is two-step: confirm=false returns a preview (nothing changes),
// confirm=true performs it. Writes are stamped "<real name> (via AI · <client>)" and logged to mcp_audit_log
// (deletes keep a full snapshot of the removed rows in before_data so they can be restored by hand).
const db = adminAuthClient as any;

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

const confirmField = z
    .boolean()
    .default(false)
    .describe("false = preview only (nothing changes). Show the preview to the user, and only after they approve call again with true.");

function requireWrite() {
    const a = currentActor();
    if (!a.canWrite) throw new Error("This connection has no personal login, so it is read-only. Connect with your own account (OAuth) to make changes.");
    return a;
}

async function run(fn: () => Promise<any>) {
    try {
        return await fn();
    } catch (e: any) {
        return fail(e?.message ?? String(e));
    }
}

function diff(before: Record<string, any>, changes: Record<string, any>) {
    const out: Record<string, { from: any; to: any }> = {};
    for (const [k, v] of Object.entries(changes)) {
        if (JSON.stringify(before?.[k] ?? null) !== JSON.stringify(v ?? null)) out[k] = { from: before?.[k] ?? null, to: v };
    }
    return out;
}

async function countWhere(table: string, col: string, val: string) {
    const { count, error } = await db.from(table).select("*", { count: "exact", head: true }).eq(col, val);
    if (error) throw new Error(`${table}: ${error.message}`);
    return count ?? 0;
}

async function rowsWhere(table: string, col: string, vals: string[]) {
    if (!vals.length) return [];
    const out: any[] = [];
    for (let i = 0; i < vals.length; i += 200) {
        const { data, error } = await db.from(table).select("*").in(col, vals.slice(i, i + 200));
        if (error) throw new Error(`${table}: ${error.message}`);
        out.push(...(data ?? []));
    }
    return out;
}

// ─────────────────────────────── Job requisitions ───────────────────────────────

const jrFields = {
    position_jr: z.string().min(1).describe("Position title"),
    bu: z.string().min(1).describe("Business unit, e.g. CG, CHR, CPN, CRC, CRV, Europe, Non BU — reuse an existing value"),
    sub_bu: z.string().optional().describe("Sub business unit / company"),
    jr_type: z.enum(["New", "Replacement"]).default("New"),
    original_jr_id: z.string().optional().describe("Only for Replacement: the JR being replaced"),
    request_date: z.string().optional().describe("YYYY-MM-DD, defaults to today"),
    job_description: z.string().optional().describe("Full JD text (you may draft it with the user first)"),
    budget_min: z.number().optional().describe("Salary budget, THB / month"),
    budget_max: z.number().optional(),
    budget_note: z.string().optional(),
};

async function knownBus(): Promise<string[]> {
    const { data } = await db.from("job_requisitions").select("bu").not("bu", "is", null).limit(5000);
    return [...new Set((data ?? []).map((r: any) => r.bu))].sort() as string[];
}

export const createJr = {
    name: "create_jr",
    annotations: WRITE,
    config: {
        title: "Create a job requisition (JR)",
        description:
            "Create a new JR exactly like the web form: next JR number, create_by = the user (via AI), and the usual n8n " +
            "'Job Description Upload' webhook fires. Ask the user for anything missing (position, BU, New/Replacement). " +
            "confirm=false shows the preview first.",
        inputSchema: z.object({ ...jrFields, confirm: confirmField }),
    },
    handler: (a: any) =>
        run(async () => {
            const actor = requireWrite();
            const { confirm, ...data } = a;
            const payload = { ...data, request_date: data.request_date ?? new Date().toISOString().slice(0, 10), is_active: "Active", create_by: actor.label };
            const warnings: string[] = [];
            const bus = await knownBus();
            if (!bus.includes(payload.bu)) warnings.push(`BU "${payload.bu}" is new — existing values: ${bus.join(", ")}`);
            if (payload.jr_type === "Replacement" && !payload.original_jr_id) warnings.push("Replacement JR without original_jr_id");

            if (!confirm) return ok({ preview: true, will_create: payload, warnings, next: "Show this to the user; call again with confirm=true after they approve." });

            const jr: any = await createJobRequisition(payload);
            if (!jr) throw new Error("Create failed (see server log)");
            await audit({ tool: "create_jr", action: "write", target_table: "job_requisitions", params: payload, affected_rows: 1, after_data: jr });
            return ok({ created: true, jr_id: jr.id ?? jr.jr_id, position: payload.position_jr, by: actor.label });
        }),
};

export const updateJr = {
    name: "update_jr",
    annotations: WRITE,
    config: {
        title: "Update a job requisition",
        description:
            "Change fields of an existing JR (position, BU, JD, note, budget, is_active Active/Inactive/Closed …). " +
            "Uses the same save as the web page (closed_date handled, n8n update webhook fires). confirm=false shows a before/after diff.",
        inputSchema: z.object({
            jr_id: z.string(),
            changes: z
                .object({
                    position_jr: z.string(),
                    bu: z.string(),
                    sub_bu: z.string(),
                    jr_type: z.enum(["New", "Replacement"]),
                    original_jr_id: z.string(),
                    request_date: z.string(),
                    job_description: z.string(),
                    jr_note: z.string(),
                    is_active: z.enum(["Active", "Inactive", "Closed"]),
                    budget_min: z.number().nullable(),
                    budget_max: z.number().nullable(),
                    budget_note: z.string().nullable(),
                })
                .partial(),
            confirm: confirmField,
        }),
    },
    handler: ({ jr_id, changes, confirm }: any) =>
        run(async () => {
            const actor = requireWrite();
            const { data: before, error } = await db.from("job_requisitions").select("*").eq("jr_id", jr_id).maybeSingle();
            if (error) throw new Error(error.message);
            if (!before) throw new Error(`JR ${jr_id} not found`);
            const d = diff(before, changes);
            if (!Object.keys(d).length) return ok({ preview: true, message: "Nothing would change — values are already the same." });
            if (!confirm) return ok({ preview: true, jr_id, changes: d, next: "Show this to the user; call again with confirm=true after they approve." });

            const { jr_note, ...rest } = changes;
            if (Object.keys(rest).length) {
                // The web save writes every field, so send the full current row merged with the changes.
                const res = await updateJobRequisition(jr_id, { ...before, ...rest });
                if (!res.success) throw new Error(res.error ?? "Update failed");
            }
            if (jr_note !== undefined) {
                const { error: e2 } = await db.from("job_requisitions").update({ jr_note }).eq("jr_id", jr_id);
                if (e2) throw new Error(e2.message);
            }
            await audit({ tool: "update_jr", action: "write", target_table: "job_requisitions", params: { jr_id, changes }, affected_rows: 1, before_data: before });
            return ok({ updated: true, jr_id, changes: d, by: actor.label });
        }),
};

export const deleteJr = {
    name: "delete_jr",
    annotations: DESTRUCTIVE,
    config: {
        title: "Delete a job requisition",
        description:
            "Permanently delete a JR together with its candidate list (jr_candidates) and their status history (status_log), " +
            "same as the web delete. Refused if the JR has placements (employment_record). confirm=false shows what would be removed. " +
            "Always tell the user clearly what will be lost before they confirm.",
        inputSchema: z.object({ jr_id: z.string(), confirm: confirmField }),
    },
    handler: ({ jr_id, confirm }: any) =>
        run(async () => {
            const actor = requireWrite();
            const { data: jr, error } = await db.from("job_requisitions").select("*").eq("jr_id", jr_id).maybeSingle();
            if (error) throw new Error(error.message);
            if (!jr) throw new Error(`JR ${jr_id} not found`);
            const jrc = await rowsWhere("jr_candidates", "jr_id", [jr_id]);
            const logs = await rowsWhere("status_log", "jr_candidate_id", jrc.map((r) => r.jr_candidate_id).filter(Boolean));
            const placements = await countWhere("employment_record", "jr_id", jr_id);
            const summary = { jr_id, position: jr.position_jr, bu: jr.bu, candidates_in_jr: jrc.length, status_log_rows: logs.length, placements };
            if (placements > 0) throw new Error(`JR ${jr_id} has ${placements} placement record(s) in employment_record — not deleting. Close it instead (update_jr is_active=Closed).`);
            if (!confirm) return ok({ preview: true, will_delete: summary, next: "Show this to the user; call again with confirm=true only if they approve." });

            const res = await deleteJobRequisition(jr_id);
            if (!res.success) throw new Error(res.error ?? "Delete failed");
            await audit({ tool: "delete_jr", action: "write", target_table: "job_requisitions", params: { jr_id }, affected_rows: 1,
                before_data: { job_requisitions: jr, jr_candidates: jrc, status_log: logs } });
            return ok({ deleted: true, ...summary, by: actor.label, note: "A full copy of the deleted rows is kept in mcp_audit_log." });
        }),
};

// ─────────────────────────────── Candidates ───────────────────────────────

const PROTECTED_CANDIDATE_COLS = new Set(["candidate_id", "created_by", "created_date"]);

async function duplicateCheck(name: string, linkedin?: string, email?: string) {
    const { data, error } = await db.rpc("find_duplicate_candidates", {
        p_names: [name.trim().toLowerCase(), normalizeName(name).toLowerCase()],
        p_linkedins: linkedin ? [normalizeLinkedIn(linkedin)] : [],
        p_emails: email ? [normalizeEmail(email)] : [],
    });
    if (error) throw new Error(error.message);
    const found: any[] = [...(data ?? [])];
    // Stored LinkedIn URLs vary (http/https, www/th., trailing slash), so also match on the /in/<slug> part.
    const slug = linkedInSlug(linkedin);
    if (slug) {
        const { data: bySlug, error: e2 } = await db.from("Candidate Profile").select("candidate_id,name,linkedin,email").ilike("linkedin", `%/in/${slug.replace(/[%_]/g, "\\$&")}%`).limit(20);
        if (e2) throw new Error(e2.message);
        for (const c of bySlug ?? []) if (!found.some((f) => f.candidate_id === c.candidate_id)) found.push(c);
    }
    const em = email ? normalizeEmail(email) : "";
    return found.map((c: any) => ({
        candidate_id: c.candidate_id,
        name: c.name,
        linkedin: c.linkedin,
        strong: (!!slug && linkedInSlug(c.linkedin) === slug) || (!!em && !!c.email && normalizeEmail(c.email) === em),
    }));
}

function linkedInSlug(url?: string | null): string {
    const m = (url ?? "").match(/linkedin\.com\/in\/([^/?#\s]+)/i);
    if (!m) return "";
    try {
        return decodeURIComponent(m[1]).toLowerCase();
    } catch {
        return m[1].toLowerCase();
    }
}

export const createCandidate = {
    name: "create_candidate",
    annotations: WRITE,
    config: {
        title: "Create a candidate",
        description:
            "Add one candidate profile by hand (new candidate_id like C0xxxx, created_by = the user via AI). " +
            "The preview checks for existing people with the same LinkedIn / email / name. Work history is not scraped — " +
            "add details later with update_candidate.",
        inputSchema: z.object({
            name: z.string().min(1),
            linkedin: z.string().optional(),
            email: z.string().optional(),
            mobile_phone: z.string().optional(),
            gender: z.string().optional(),
            nationality: z.string().optional(),
            age: z.number().int().optional(),
            job_function: z.string().optional(),
            confirm: confirmField,
        }),
    },
    handler: (a: any) =>
        run(async () => {
            const actor = requireWrite();
            const { confirm, ...fields } = a;
            const dups = await duplicateCheck(fields.name, fields.linkedin, fields.email);
            const warnings = dups.length
                ? [`Possible existing record(s): ${dups.map((d: any) => `${d.candidate_id} ${d.name}${d.strong ? " (same LinkedIn/email — almost certainly the same person)" : " (same name)"}`).join("; ")}`]
                : [];
            if (!confirm) return ok({ preview: true, will_create: fields, possible_duplicates: dups, warnings, next: "Show this to the user; call again with confirm=true after they approve." });

            const { data: range, error: rErr } = await db.rpc("reserve_candidate_ids", { batch_size: 1 });
            if (rErr || !range?.length) throw new Error("Could not reserve a candidate_id: " + (rErr?.message ?? "empty"));
            const candidate_id = `C${String(range[0].start_id).padStart(5, "0")}`;
            const now = new Date().toISOString();
            const row = { candidate_id, ...fields, age_source: fields.age != null ? "manual" : undefined, created_date: now, modify_date: now, created_by: actor.label };
            const { error } = await db.from("Candidate Profile").insert(row);
            if (error) throw new Error(error.message);
            await audit({ tool: "create_candidate", action: "write", target_table: "Candidate Profile", params: fields, affected_rows: 1, after_data: row });
            return ok({ created: true, candidate_id, name: fields.name, by: actor.label });
        }),
};

export const updateCandidate = {
    name: "update_candidate",
    annotations: WRITE,
    config: {
        title: "Update a candidate profile",
        description:
            "Change columns of one row in \"Candidate Profile\" (e.g. email, mobile_phone, gender, nationality, age, job_function, " +
            "candidate_status (text array), blacklist_note, salary/benefit fields …). Column names must match the table. " +
            "modify_date is set automatically. confirm=false shows a before/after diff.",
        inputSchema: z.object({
            candidate_id: z.string(),
            changes: z.record(z.string(), z.any()).describe("{ column: new value }"),
            confirm: confirmField,
        }),
    },
    handler: ({ candidate_id, changes, confirm }: any) =>
        run(async () => {
            const actor = requireWrite();
            const { data: before, error } = await db.from("Candidate Profile").select("*").eq("candidate_id", candidate_id).maybeSingle();
            if (error) throw new Error(error.message);
            if (!before) throw new Error(`Candidate ${candidate_id} not found`);
            const bad = Object.keys(changes).filter((k) => !(k in before) || PROTECTED_CANDIDATE_COLS.has(k));
            if (bad.length) throw new Error(`Not allowed / unknown column(s): ${bad.join(", ")}`);
            const d = diff(before, changes);
            if (!Object.keys(d).length) return ok({ preview: true, message: "Nothing would change — values are already the same." });
            if (!confirm) return ok({ preview: true, candidate_id, name: before.name, changes: d, next: "Show this to the user; call again with confirm=true after they approve." });

            const { error: uErr } = await db.from("Candidate Profile").update({ ...changes, modify_date: new Date().toISOString() }).eq("candidate_id", candidate_id);
            if (uErr) throw new Error(uErr.message);
            await audit({ tool: "update_candidate", action: "write", target_table: "Candidate Profile", params: { candidate_id, changes }, affected_rows: 1, before_data: before });
            return ok({ updated: true, candidate_id, changes: d, by: actor.label });
        }),
};

// Tables holding real recruitment history — a candidate with rows here is not deleted by the AI.
const HISTORY_TABLES = ["jr_candidates", "employment_record", "reference_checks", "pre_screen_log", "resume_uploads"];
// Profile data removed together with the candidate.
const PROFILE_TABLES = ["candidate_experiences", "candidate_profile_enhance", "candidate_cg_profile", "internal_candidate_group"];

export const deleteCandidate = {
    name: "delete_candidate",
    annotations: DESTRUCTIVE,
    config: {
        title: "Delete a candidate",
        description:
            "Permanently delete one candidate with their work history and enhanced profile. Refused if the candidate has " +
            "recruitment history (in a JR, placement, reference check, pre-screen or resume) — remove those in the web app first. " +
            "confirm=false shows exactly what would be removed. Always confirm with the user.",
        inputSchema: z.object({ candidate_id: z.string(), confirm: confirmField }),
    },
    handler: ({ candidate_id, confirm }: any) =>
        run(async () => {
            const actor = requireWrite();
            const { data: prof, error } = await db.from("Candidate Profile").select("*").eq("candidate_id", candidate_id).maybeSingle();
            if (error) throw new Error(error.message);
            if (!prof) throw new Error(`Candidate ${candidate_id} not found`);

            const history: Record<string, number> = {};
            for (const t of HISTORY_TABLES) history[t] = await countWhere(t, "candidate_id", candidate_id);
            const blocking = Object.entries(history).filter(([, n]) => n > 0);
            if (blocking.length)
                throw new Error(`${candidate_id} ${prof.name} has recruitment history (${blocking.map(([t, n]) => `${t}: ${n}`).join(", ")}) — not deleting.`);

            const related: Record<string, any[]> = {};
            for (const t of PROFILE_TABLES) related[t] = await rowsWhere(t, "candidate_id", [candidate_id]);
            const summary = { candidate_id, name: prof.name, linkedin: prof.linkedin, ...Object.fromEntries(PROFILE_TABLES.map((t) => [t, related[t].length])) };
            if (!confirm) return ok({ preview: true, will_delete: summary, next: "Show this to the user; call again with confirm=true only if they approve." });

            for (const t of PROFILE_TABLES) {
                if (!related[t].length) continue;
                const { error: e } = await db.from(t).delete().eq("candidate_id", candidate_id);
                if (e) throw new Error(`${t}: ${e.message}`);
            }
            const { error: dErr } = await db.from("Candidate Profile").delete().eq("candidate_id", candidate_id);
            if (dErr) throw new Error(dErr.message);
            await audit({ tool: "delete_candidate", action: "write", target_table: "Candidate Profile", params: { candidate_id }, affected_rows: 1,
                before_data: { "Candidate Profile": prof, ...related } });
            return ok({ deleted: true, ...summary, by: actor.label, note: "A full copy of the deleted rows is kept in mcp_audit_log." });
        }),
};

export const writeTools = [createJr, updateJr, deleteJr, createCandidate, updateCandidate, deleteCandidate];
