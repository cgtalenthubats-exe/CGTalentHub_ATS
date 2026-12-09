// Placement -> candidate profile loop (shared by the web actions and the backfill script).
//
// For one employment_record this keeps the candidate's profile in step:
//   * Tags      Active   -> + "Internal Candidate", - "Ex-Central"
//               Resigned -> + "Ex-Central", - "Internal Candidate"   (unless they still have another Active record)
//   * Experience (one row per placement, linked by candidate_experiences.employment_record_id)
//               Active   -> Current, end_date "Present", primary; the previous primary Current job is
//                           closed with end_date = this job's start date
//               Resigned -> Past, end_date = resign date (other jobs are NOT touched)
//
// Rules worth knowing:
//   - needs company_id + hire_date (Start Date) to create an experience; tags are synced regardless
//   - if the candidate already has a row at the same company (still Current, or same start month) it is
//     ADOPTED (linked) instead of duplicated — covers people who did update LinkedIn
//   - safe to call repeatedly (idempotent); editing the placement updates the linked row
//
// No next/* imports on purpose: scripts/backfill-placement-profiles.ts runs this outside Next.
import { parseAnyDate } from "./date-utils";

export const INTERNAL_TAG = "Internal Candidate";
export const EX_CENTRAL_TAG = "Ex-Central";

export type PlacementSyncResult = {
    success: boolean;
    candidateId?: string;
    actions: string[];
    skipped?: string;
    error?: string;
};

/** "2026-04-01" | "4-2026" | ... -> "4-2026" (the M-YYYY format the experience table uses). */
export function toMonthYear(input: string | null | undefined): string | null {
    if (!input) return null;
    const s = String(input).trim();
    // Parse ISO by hand: new Date("2026-04-01") is UTC midnight and can roll back a day/month in other time zones.
    const iso = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
    if (iso) return `${parseInt(iso[2], 10)}-${iso[1]}`;
    const d = parseAnyDate(s);
    return d ? `${d.getMonth() + 1}-${d.getFullYear()}` : null;
}

/** year*12+month, for comparing two dates at month precision. null when unparseable. */
function monthIndex(input: string | null | undefined): number | null {
    const my = toMonthYear(input);
    if (!my) return null;
    const [m, y] = my.split("-").map(Number);
    return y * 12 + m;
}

const isRealEndDate = (v: string | null | undefined) => {
    const t = (v ?? "").toString().trim().toLowerCase();
    return t !== "" && t !== "present";
};

export async function syncPlacementToProfile(
    client: any,
    employmentRecordId: string,
    // mirror=false: for an already-linked experience row, touch only employment state (Current/Past, dates),
    // not position/company/start. Used by resignations and the backfill so rows adopted from LinkedIn keep
    // the candidate's own wording; editing the placement (default mirror=true) still pushes its changes.
    opts: { dryRun?: boolean; mirror?: boolean } = {}
): Promise<PlacementSyncResult> {
    const actions: string[] = [];
    const dryRun = !!opts.dryRun;

    // Records what will be done; performs it unless dry-run. Any DB error aborts the sync.
    const run = async (desc: string, fn: () => PromiseLike<{ error?: any }>) => {
        actions.push(desc);
        if (dryRun) return;
        const res = await fn();
        if (res?.error) throw new Error(`${desc}: ${res.error.message ?? res.error}`);
    };

    try {
        const { data: er, error: erErr } = await client
            .from("employment_record")
            .select("employment_record_id, candidate_id, position, hire_date, company_id, hiring_status, resign_date")
            .eq("employment_record_id", employmentRecordId)
            .maybeSingle();
        if (erErr) throw new Error(erErr.message);
        if (!er) return { success: false, actions, error: `employment_record ${employmentRecordId} not found` };
        if (!er.candidate_id) return { success: true, actions, skipped: "no candidate_id" };

        const candidateId: string = er.candidate_id;
        const isActive = er.hiring_status === "Active";
        const isResigned = er.hiring_status === "Resigned";

        // ───────────────────────── 1. Tags ─────────────────────────
        let wantAdd: string | null = null;
        let wantRemove: string | null = null;
        if (isActive) {
            wantAdd = INTERNAL_TAG; wantRemove = EX_CENTRAL_TAG;
        } else if (isResigned) {
            // Re-hired / second placement: still internal, leave the tags alone.
            const { count } = await client
                .from("employment_record")
                .select("employment_record_id", { count: "exact", head: true })
                .eq("candidate_id", candidateId)
                .eq("hiring_status", "Active")
                .neq("employment_record_id", employmentRecordId);
            if (!count) { wantAdd = EX_CENTRAL_TAG; wantRemove = INTERNAL_TAG; }
        }
        if (wantAdd) {
            const { data: profile, error: pErr } = await client
                .from("Candidate Profile")
                .select("candidate_status")
                .eq("candidate_id", candidateId)
                .maybeSingle();
            if (pErr) throw new Error(pErr.message);
            if (profile) {
                const current: string[] = Array.isArray(profile.candidate_status) ? profile.candidate_status : [];
                const next = current.filter(s => s !== wantRemove);
                if (!next.includes(wantAdd)) next.push(wantAdd);
                const changed = next.length !== current.length || next.some((s, i) => s !== current[i]);
                if (changed) {
                    await run(`tags: ${current.join(", ") || "(none)"} -> ${next.join(", ")}`, () =>
                        client.from("Candidate Profile").update({ candidate_status: next }).eq("candidate_id", candidateId)
                    );
                }
            }
        }

        // ───────────────────────── 2. Experience ─────────────────────────
        const startMY = toMonthYear(er.hire_date);
        const endMY = isResigned ? toMonthYear(er.resign_date) : null;

        const { data: linked, error: lErr } = await client
            .from("candidate_experiences")
            .select("id, is_current_job, end_date, is_primary_current")
            .eq("employment_record_id", employmentRecordId)
            .maybeSingle();
        if (lErr) throw new Error(lErr.message);

        if (!linked && (!er.company_id || !startMY)) {
            const why = !er.company_id ? "no company on the placement" : "no Start Date yet";
            return { success: true, candidateId, actions, skipped: `experience not created: ${why}` };
        }

        let company: { company_master: string; industry: string | null; group: string | null } | null = null;
        if (er.company_id) {
            const { data: c } = await client
                .from("company_master")
                .select("company_master, industry, group")
                .eq("company_id", er.company_id)
                .maybeSingle();
            company = c ?? null;
        }
        // Fields that mirror the placement. Only included when we actually know them.
        const mirrored: Record<string, any> = {};
        if (er.position) mirrored.position = er.position;
        if (company) {
            mirrored.company = company.company_master;
            mirrored.company_id = er.company_id;
            mirrored.company_industry = company.industry ?? null;
            mirrored.company_group = company.group ?? null;
        }
        if (startMY) mirrored.start_date = startMY;

        // What the row's employment state should be, given the placement status.
        const statusFields = (existingEnd: string | null): Record<string, any> | null => {
            if (isResigned) {
                return { is_current_job: "Past", is_primary_current: false, end_date: endMY ?? (isRealEndDate(existingEnd) ? existingEnd : null) };
            }
            if (isActive) return { is_current_job: "Current", end_date: "Present" };
            return null;
        };

        const clearOtherPrimaries = (exceptId?: number | string) => run("clear previous primary flag", () => {
            let q = client.from("candidate_experiences").update({ is_primary_current: false })
                .eq("candidate_id", candidateId).eq("is_primary_current", true);
            if (exceptId !== undefined) q = q.neq("id", exceptId);
            return q;
        });

        // ── A. Already linked: keep it in step with the placement ──
        if (linked) {
            const patch: Record<string, any> = opts.mirror === false ? {} : { ...mirrored };
            // Only a resignation changes employment state here. For an Active placement the row's
            // Current/Past state is left as is (it may have been adopted from the candidate's own LinkedIn
            // data, where they have since moved on).
            if (isResigned) Object.assign(patch, statusFields(linked.end_date));
            if (Object.keys(patch).length) {
                await run(`update linked experience #${linked.id}`, () =>
                    client.from("candidate_experiences").update(patch).eq("id", linked.id));
            }
            return { success: true, candidateId, actions };
        }

        // ── B. Not linked yet: adopt an existing row at the same company, else insert ──
        const { data: exps, error: eErr } = await client
            .from("candidate_experiences")
            .select("id, position, company, company_id, start_date, end_date, is_current_job, is_primary_current, employment_record_id")
            .eq("candidate_id", candidateId);
        if (eErr) throw new Error(eErr.message);
        const rows: any[] = exps ?? [];
        const newStartIdx = monthIndex(er.hire_date);

        // The same employer often exists under several company_master ids (e.g. "Centara Hotels & Resorts"
        // 529 vs 6987), so "already has this job" is decided by START DATE first, not company_id alone:
        //   A  same company_id, and still Current or same start month
        //   B  same start month at any company
        //   C  start within 1 month, and company names begin with the same word
        const firstWord = (s: string | null | undefined) =>
            (s ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").trim().split(/\s+/)[0] ?? "";
        const targetWord = firstWord(company?.company_master);
        const unlinked = rows.filter(e => !e.employment_record_id);
        const byCurrentFirst = (a: any, b: any) => Number(b.is_current_job === "Current") - Number(a.is_current_job === "Current");
        const adoptable =
            unlinked.filter(e => e.company_id === er.company_id && (e.is_current_job === "Current" || toMonthYear(e.start_date) === startMY)).sort(byCurrentFirst)[0] ??
            unlinked.filter(e => toMonthYear(e.start_date) === startMY).sort(byCurrentFirst)[0] ??
            unlinked.filter(e => {
                const idx = monthIndex(e.start_date);
                return idx !== null && newStartIdx !== null && Math.abs(idx - newStartIdx) <= 1
                    && targetWord.length >= 3 && firstWord(e.company) === targetWord;
            }).sort(byCurrentFirst)[0];

        if (adoptable) {
            const patch: Record<string, any> = { employment_record_id: employmentRecordId };
            // Only ever END an adopted row (resignation). A row the candidate maintains themselves is
            // never rewritten into a different state while the placement is Active.
            if (isResigned) Object.assign(patch, statusFields(adoptable.end_date));
            await run(`adopt existing experience #${adoptable.id} (${adoptable.position} @ ${adoptable.company})`, () =>
                client.from("candidate_experiences").update(patch).eq("id", adoptable.id));
            if (isActive && adoptable.is_current_job !== "Current") {
                actions.push(`note: adopted row #${adoptable.id} is marked Past in the profile; left as is`);
            }
            return { success: true, candidateId, actions };
        }

        // Row to insert. Defaults to the placement's own state; Active may become "Past" below.
        let insertState: Record<string, any> = { ...(statusFields(null) ?? {}), is_primary_current: isActive };

        if (isActive) {
            const currents = rows.filter(e => e.is_current_job === "Current");
            const prev =
                currents.find(e => e.is_primary_current) ??
                [...currents].sort((a, b) => (monthIndex(b.start_date) ?? -1) - (monthIndex(a.start_date) ?? -1))[0];
            const prevStart = prev ? monthIndex(prev.start_date) : null;

            if (prev && prevStart !== null && newStartIdx !== null && prevStart > newStartIdx) {
                // The candidate's current job started AFTER this placement (promotion / later move), so this
                // placement is history: record it as a Past role that ended when that job began. Leave the
                // current job and the primary flag alone.
                insertState = { is_current_job: "Past", is_primary_current: false, end_date: toMonthYear(prev.start_date) };
                actions.push(`placement is older than current job #${prev.id} (${prev.position}) -> recorded as Past, ended ${insertState.end_date}`);
            } else {
                // Normal case: close the previous main job at this job's start date, take over primary.
                if (prev) {
                    await run(`close previous job #${prev.id} (${prev.position} @ ${prev.company}) at ${startMY}`, () =>
                        client.from("candidate_experiences").update({
                            is_current_job: "Past",
                            is_primary_current: false,
                            end_date: isRealEndDate(prev.end_date) ? prev.end_date : startMY,
                        }).eq("id", prev.id));
                }
                if (rows.some(e => e.is_primary_current && (!prev || e.id !== prev.id))) await clearOtherPrimaries();
            }
        }

        const insertRow: Record<string, any> = {
            candidate_id: candidateId,
            employment_record_id: employmentRecordId,
            ...mirrored,
            ...insertState,
        };
        const tail = insertState.is_current_job === "Current" ? " (Present)" : ` to ${insertState.end_date ?? "?"}`;
        await run(`insert experience: ${er.position ?? "?"} @ ${company?.company_master ?? "?"} from ${startMY}${tail}`, () =>
            client.from("candidate_experiences").insert(insertRow));

        return { success: true, candidateId, actions };
    } catch (e: any) {
        return { success: false, actions, error: e?.message ?? String(e) };
    }
}
