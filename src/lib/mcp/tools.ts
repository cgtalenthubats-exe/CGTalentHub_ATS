import { z } from "zod";
import { adminAuthClient } from "@/lib/supabase/admin";
import { normalizeEmail, normalizeLinkedIn, normalizeName } from "@/lib/candidate-utils";
import { bulkAddCandidatesToJR } from "@/app/actions/jr-candidates";
import { batchUpdateCandidateStatus } from "@/app/actions/status-updates";
import { setPrimaryExperience } from "@/app/actions/candidate";
import { triggerCandidateRefresh } from "@/app/actions/n8n-actions";
import { processCsvUpload } from "@/app/actions/csv-actions";
import { audit, currentActor } from "./context";
import { links } from "./links";
import { GUIDE_TOPICS } from "./guide";
import { PLAYBOOKS, playbookIndex } from "./playbooks";
import {
    isBlockedSql,
} from "./sensitive";

const db = adminAuthClient as any;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_IDS = 50000;
const QUERY_TIMEOUT_MS = 55_000;      // Vercel function limit is 60s (maxDuration in route.ts)
const MAX_RESPONSE_CHARS = 300_000;   // keep one tool result digestible for the client model
const PREVIEW_TTL_MIN = 30;

const sig = () => AbortSignal.timeout(QUERY_TIMEOUT_MS);

export function ok(data: unknown) {
    return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

export function fail(message: string) {
    return { isError: true, content: [{ type: "text" as const, text: message }] };
}

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const WRITE_DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const WRITE_EXTERNAL = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

function requireWrite() {
    const a = currentActor();
    if (!a.canWrite) {
        return fail("This connection has no user identity (shared token), so it cannot change data. Connect with your own login (Claude/ChatGPT connector) to make changes.");
    }
    return null;
}

/** Runs read-only SQL through the mcp_read_sql RPC. */
async function readSql(sql: string, offset = 0, limit = 500): Promise<{ rows: any[]; has_more: boolean }> {
    const { data, error } = await db.rpc("mcp_read_sql", { p_sql: sql, p_offset: offset, p_limit: limit }).abortSignal(sig());
    if (error) throw new Error(error.message);
    return { rows: data?.rows ?? [], has_more: !!data?.has_more };
}

const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const isSafeId = (s: string) => /^[A-Za-z0-9_-]{1,40}$/.test(s);

/** primary → any Current → first in list */
function pickPrimary(list: any[]) {
    return list.find((e) => e.is_primary_current === true)
        ?? list.find((e) => e.is_current_job === "Current")
        ?? list[0] ?? null;
}

async function chunkedIn(table: string, select: string, column: string, ids: string[], size = 200) {
    const out: any[] = [];
    for (let i = 0; i < ids.length; i += size) {
        const { data, error } = await db.from(table).select(select).in(column, ids.slice(i, i + size)).abortSignal(sig());
        if (error) throw new Error(error.message);
        out.push(...(data ?? []));
    }
    return out;
}

// ─────────────────────────────── Knowledge ───────────────────────────────

export const getAtsGuide = {
    name: "get_ats_guide",
    annotations: READ,
    config: {
        title: "CG-ERS guide (data model, definitions, rules)",
        description:
            "Read this first in every conversation (topic 'overview'). Explains the database, how tables join, business " +
            "definitions (candidate_status labels, JR pipeline statuses, Internal / Ex-Central, Over-aged…), SQL patterns, " +
            "data-quality traps, writing rules and where photos/logos are. Topics: " + Object.keys(GUIDE_TOPICS).join(", ") + ".",
        inputSchema: z.object({
            topic: z.enum(Object.keys(GUIDE_TOPICS) as [string, ...string[]]).default("overview"),
        }),
    },
    handler: async ({ topic }: { topic: string }) => ({
        content: [{ type: "text" as const, text: GUIDE_TOPICS[topic] ?? GUIDE_TOPICS.overview }],
    }),
};

export const getPlaybook = {
    name: "get_playbook",
    annotations: READ,
    config: {
        title: "Playbook (step-by-step method for a task)",
        description:
            "Step-by-step method for recruiter tasks: " + Object.keys(PLAYBOOKS).join(", ") +
            ". Call without a name to list them. Use before sourcing, talent mapping, market research, candidate deep dives, " +
            "org intelligence, compensation benchmarks, JR briefings or data clean-ups.",
        inputSchema: z.object({ name: z.string().optional() }),
    },
    handler: async ({ name }: { name?: string }) => {
        if (!name || !PLAYBOOKS[name]) return ok({ playbooks: playbookIndex(), note: name ? `Unknown playbook '${name}'.` : undefined });
        const p = PLAYBOOKS[name];
        return { content: [{ type: "text" as const, text: `# ${p.title}\nWhen: ${p.when}\n${p.body}` }] };
    },
};

// ─────────────────────────────── Reads ───────────────────────────────

export const runSql = {
    name: "run_sql",
    annotations: READ,
    config: {
        title: "Run read-only SQL",
        description:
            "Run any read-only SQL (one SELECT / WITH … SELECT) against the CG-ERS Postgres database — all tables, joins, " +
            "aggregates. Results are paged (default 500 rows): keep calling with next_offset while has_more is true when you " +
            "need every row; prefer GROUP BY/COUNT in SQL for analysis. Quote \"Candidate Profile\". See get_ats_guide " +
            "topics 'schema' and 'sql'.",
        inputSchema: z.object({
            sql: z.string().min(1).describe("A single read-only SELECT statement"),
            offset: z.number().int().min(0).default(0),
            limit: z.number().int().min(1).max(2000).default(500).describe("Rows per page (max 2000)"),
        }),
    },
    handler: async (a: { sql: string; offset: number; limit: number }) => {
        if (isBlockedSql(a.sql)) return fail("That table/schema holds credentials or system data and is not readable through the connector.");

        let res;
        try {
            res = await readSql(a.sql, a.offset, a.limit);
        } catch (e: any) {
            return fail(`SQL error: ${e.message}. Check column names with get_ats_guide('schema') or information_schema.columns.`);
        }

        // Keep one response digestible: trim rows past the char budget and continue via next_offset.
        let rows = res.rows;
        let hasMore = res.has_more;
        let size = 0;
        for (let i = 0; i < rows.length; i++) {
            size += JSON.stringify(rows[i]).length + 1;
            if (size > MAX_RESPONSE_CHARS) {
                rows = rows.slice(0, Math.max(i, 1));
                hasMore = true;
                break;
            }
        }

        return ok({
            returned: rows.length,
            offset: a.offset,
            has_more: hasMore,
            next_offset: hasMore ? a.offset + rows.length : null,
            note: hasMore ? "More rows available — call again with next_offset, or aggregate in SQL. Tell the user if this will take a while." : undefined,
            rows,
        });
    },
};

const arr = () => z.array(z.string()).default([]);

export const filterShape = {
    position_search: arr().describe("Free-text position terms (ilike on position + position_keyword), e.g. ['General Manager','Hotel Manager']"),
    position_keywords: arr().describe("Exact values from position_keyword_vocab.keyword"),
    position_levels: arr().describe("'C-Level' | 'VP' | 'Director' | 'Manager' | 'Supervisor' | 'Staff'"),
    positions: arr().describe("Exact position titles"),
    companies: arr(),
    exclude_companies: arr(),
    countries: arr().describe("Work country (from experiences, reliable rows only)"),
    exclude_countries: arr(),
    based_in_countries: arr().describe("Current residence country"),
    regions: arr(),
    hotel_chains: arr().describe("Parent chain names e.g. 'IHG Hotels & Resorts'"),
    hotel_sub_brands: arr(),
    hotel_ratings: arr().describe("'3 Star' | '4 Star' | '5 Star' | 'Unknown'"),
    industry_group: z.string().nullable().default(null),
    industries: arr(),
    job_functions: arr(),
    exclude_keywords: arr(),
    genders: arr(),
    nationalities: arr(),
    age_min: z.number().nullable().default(null),
    age_max: z.number().nullable().default(null),
    current_only: z.boolean().default(false).describe("Only candidates currently in a matching role"),
    current_and_latest: z.boolean().default(true),
    internal_only: z.boolean().default(false),
};

export const filterSchema = z.object(filterShape);
export type McpFilters = z.infer<typeof filterSchema>;

function toRpcParams(f: McpFilters) {
    return {
        p_position_keywords: f.position_keywords,
        p_position_levels: f.position_levels,
        p_positions: f.positions,
        p_companies: f.companies,
        p_countries: f.countries,
        p_based_in_countries: f.based_in_countries,
        p_regions: f.regions,
        p_hotel_ratings: f.hotel_ratings,
        p_hotel_chains: f.hotel_chains,
        p_industry_group: f.industry_group ?? null,
        p_industries: f.industries,
        p_current_only: f.current_only,
        p_job_functions: f.job_functions,
        p_exclude_companies: f.exclude_companies,
        p_exclude_countries: f.exclude_countries,
        p_exclude_keywords: f.exclude_keywords,
        p_hotel_sub_brands: f.hotel_sub_brands,
        p_genders: f.genders,
        p_nationalities: f.nationalities,
        p_age_min: f.age_min ?? null,
        p_age_max: f.age_max ?? null,
        p_age_include_unknown: true,
        p_current_and_latest: f.current_and_latest,
        p_position_search: f.position_search.slice(0, 80),
        p_internal_only: f.internal_only,
    };
}

function hasAnyFilter(f: McpFilters) {
    return (
        f.position_search.length || f.position_keywords.length || f.position_levels.length ||
        f.positions.length || f.companies.length || f.countries.length || f.based_in_countries.length ||
        f.regions.length || f.hotel_ratings.length || f.hotel_chains.length || f.hotel_sub_brands.length ||
        f.industry_group || f.industries.length || f.job_functions.length || f.genders.length ||
        f.nationalities.length || f.age_min != null || f.age_max != null || f.internal_only
    );
}

const pageArgs = {
    limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Rows per page (max ${MAX_LIMIT})`),
    offset: z.number().int().min(0).default(0),
};

function page<T>(rows: T[], total: number, limit: number, offset: number) {
    return { total, limit, offset, returned: rows.length, has_more: offset + rows.length < total, rows };
}

export const searchCandidates = {
    name: "search_candidates",
    annotations: READ,
    config: {
        title: "Search candidates",
        description:
            "Structured candidate search with the same filter engine as the /ai-search-demo page. At least one filter is " +
            "required. Returns summary counts (total/current/companies/countries) plus one page of candidates with photo, " +
            "labels and their current/latest experience. Page with offset while has_more. For anything this can't express, use run_sql.",
        inputSchema: z.object({ ...filterShape, ...pageArgs }),
    },
    handler: async (args: McpFilters & { limit: number; offset: number }) => {
        if (!hasAnyFilter(args)) return fail("Provide at least one filter.");
        const params = toRpcParams(args);

        const [idsRes, sumRes] = await Promise.all([
            db.rpc("search_candidate_ids", params).limit(MAX_IDS).abortSignal(sig()),
            db.rpc("get_search_summary", params).abortSignal(sig()),
        ]);
        if (idsRes.error) return fail(`search failed: ${idsRes.error.message}`);

        const allIds: string[] = (idsRes.data ?? []).map((r: any) => r.candidate_id);
        const stats = sumRes.data ?? {};
        const total = allIds.length;
        const pageIds = allIds.slice(args.offset, args.offset + args.limit);

        let rows: any[] = [];
        if (pageIds.length) {
            const [profiles, exps] = await Promise.all([
                db.from("Candidate Profile")
                    .select("candidate_id,name,photo,gender,nationality,age,age_source,job_function,candidate_status,linkedin")
                    .in("candidate_id", pageIds).abortSignal(sig()),
                db.from("candidate_experiences")
                    .select("candidate_id,position,company,company_id,country,is_current_job,is_primary_current,start_date,end_date,position_level")
                    .in("candidate_id", pageIds).order("id", { ascending: false }).abortSignal(sig()),
            ]);
            if (profiles.error) return fail(`profile fetch failed: ${profiles.error.message}`);
            const byId = new Map<string, any>((profiles.data ?? []).map((p: any) => [p.candidate_id, p]));
            const expBy = new Map<string, any[]>();
            for (const e of exps.data ?? []) {
                if (!expBy.has(e.candidate_id)) expBy.set(e.candidate_id, []);
                expBy.get(e.candidate_id)!.push(e);
            }
            rows = pageIds.map((id) => ({
                ...(byId.get(id) ?? { candidate_id: id }),
                latest_experience: pickPrimary(expBy.get(id) ?? []),
                url: links.candidate(id),
            }));
        }
        return ok({ summary: { ...stats, total }, ...page(rows, total, args.limit, args.offset) });
    },
};

export const getCandidateProfile = {
    name: "get_candidate_profile",
    annotations: READ,
    config: {
        title: "Get candidate profile",
        description:
            "Full profile of one candidate: profile fields (photo URL, LinkedIn, labels), LinkedIn-derived summary " +
            "(headline, about, skills, education, languages, based-in country), all work experiences, every JR they are in " +
            "with CURRENT status, interview feedback, pre-screens and reference checks. Compensation columns are included.",
        inputSchema: z.object({ candidate_id: z.string() }),
    },
    handler: async ({ candidate_id }: { candidate_id: string }) => {
        if (!isSafeId(candidate_id)) return fail("Invalid candidate_id");

        const [p, enh, e, pre, refs, resumes] = await Promise.all([
            db.from("Candidate Profile").select("*").eq("candidate_id", candidate_id).maybeSingle().abortSignal(sig()),
            db.from("candidate_profile_enhance")
                .select("headline,about_summary,experience_summary,skills_list,education_summary,languages,current_position,current_company,country,full_address")
                .eq("candidate_id", candidate_id).maybeSingle().abortSignal(sig()),
            db.from("candidate_experiences")
                .select("id,position,company,company_id,country,city,work_location,start_date,end_date,is_current_job,is_primary_current,position_keyword,position_level,company_industry,note")
                .eq("candidate_id", candidate_id).order("id", { ascending: false }).abortSignal(sig()),
            db.from("pre_screen_log").select("pre_screen_id,screening_date,screener_Name,overall_impression,rating_score,feedback_text,feedback_file")
                .eq("candidate_id", candidate_id).abortSignal(sig()),
            db.from("reference_checks").select("id,referee_name,referee_position,referee_company,relationship,overall_rating,summary,checked_by,checked_at")
                .eq("candidate_id", candidate_id).abortSignal(sig()),
            db.from("resume_uploads").select("id,created_at,file_name,resume_url,uploader_email")
                .eq("candidate_id", candidate_id).order("created_at", { ascending: false }).abortSignal(sig()),
        ]);
        if (p.error) return fail(p.error.message);
        if (!p.data) return fail(`candidate ${candidate_id} not found`);

        let jrs: any[] = [];
        try {
            jrs = (await readSql(`
                SELECT jc.jr_candidate_id, jc.jr_id, jr.position_jr, jr.bu, jr.sub_bu, jr.is_active, jc.list_type, jc.rank,
                       jc.added_by, jc.head_recruit_feedback, s.status AS current_status, s.timestamp AS status_date,
                       (SELECT coalesce(jsonb_agg(jsonb_build_object('date', f.interview_date, 'interviewer', f."Interviewer_name",
                               'type', f."Interviewer_type", 'recommendation', f.overall_recommendation, 'rating', f.rating_score,
                               'feedback', f.feedback_text, 'feedback_file', f.feedback_file)), '[]'::jsonb)
                          FROM interview_feedback f WHERE f.jr_candidate_id = jc.jr_candidate_id) AS interview_feedback
                FROM jr_candidates jc
                LEFT JOIN job_requisitions jr ON jr.jr_id = jc.jr_id
                LEFT JOIN LATERAL (SELECT status, timestamp FROM status_log sl WHERE sl.jr_candidate_id = jc.jr_candidate_id
                                   ORDER BY log_id DESC LIMIT 1) s ON true
                WHERE jc.candidate_id = ${sqlText(candidate_id)}`, 0, 500)).rows;
        } catch (err: any) {
            jrs = [{ error: err.message }];
        }

        return ok({
            url: links.candidate(candidate_id),
            // Original files are public PDF links: profile.resume_url (current resume), resume_uploads (history),
            // interview_feedback[].feedback_file inside jrs, pre_screens[].feedback_file. Give these to the user as links.
            resume_uploads: resumes.data ?? [],
            profile: p.data,
            linkedin_summary: enh.data ?? null,
            experiences: e.data ?? [],
            primary_experience: pickPrimary(e.data ?? []),
            jrs: jrs.map((j) => (j.jr_id ? { ...j, jr_url: links.jr(j.jr_id), url: links.jrCandidate(j.jr_candidate_id, j.jr_id) } : j)),
            pre_screens: pre.data ?? [],
            reference_checks: refs.data ?? [],
        });
    },
};

export const listJrs = {
    name: "list_jrs",
    annotations: READ,
    config: {
        title: "List job requisitions",
        description: "List JRs, newest first. Optional text search on position/JR id, BU filters, active only.",
        inputSchema: z.object({
            search: z.string().optional().describe("Matches jr_id or position_jr"),
            bu: z.string().optional(),
            sub_bu: z.string().optional(),
            active_only: z.boolean().default(false),
            ...pageArgs,
        }),
    },
    handler: async (a: { search?: string; bu?: string; sub_bu?: string; active_only: boolean; limit: number; offset: number }) => {
        let q = db.from("job_requisitions")
            .select("jr_id,position_jr,bu,sub_bu,jr_type,is_active,request_date,closed_date,create_by,budget_min,budget_max,jr_note,critical_focus", { count: "exact" })
            .order("jr_number", { ascending: false })
            .range(a.offset, a.offset + a.limit - 1);
        if (a.search) {
            const s = a.search.replace(/[%,()]/g, " ").trim();
            q = q.or(`jr_id.ilike.%${s}%,position_jr.ilike.%${s}%`);
        }
        if (a.bu) q = q.eq("bu", a.bu);
        if (a.sub_bu) q = q.eq("sub_bu", a.sub_bu);
        if (a.active_only) q = q.eq("is_active", "Active");
        const { data, count, error } = await q.abortSignal(sig());
        if (error) return fail(error.message);
        return ok(page((data ?? []).map((r: any) => ({ ...r, url: links.jr(r.jr_id) })), count ?? 0, a.limit, a.offset));
    },
};

export const getJr = {
    name: "get_jr",
    annotations: READ,
    config: {
        title: "Get job requisition",
        description:
            "One JR with its pipeline: counts per CURRENT status (latest status_log) and a page of its candidates " +
            "(name, photo, labels, current status + date, list_type, rank), plus the job description and budget.",
        inputSchema: z.object({
            jr_id: z.string().describe("e.g. JR000270"),
            status: z.string().optional().describe("Only candidates whose current status is this"),
            ...pageArgs,
        }),
    },
    handler: async (a: { jr_id: string; status?: string; limit: number; offset: number }) => {
        if (!isSafeId(a.jr_id)) return fail("Invalid jr_id");
        const jrRes = await db.from("job_requisitions").select("*").eq("jr_id", a.jr_id).maybeSingle().abortSignal(sig());
        if (jrRes.error) return fail(jrRes.error.message);
        if (!jrRes.data) return fail(`JR ${a.jr_id} not found`);

        let rowsAll: any[];
        try {
            rowsAll = (await readSql(`
                SELECT jc.jr_candidate_id, jc.candidate_id, cp.name, cp.photo, cp.candidate_status, cp.job_function, cp.linkedin,
                       jc.list_type, jc.rank, jc.added_by, jc.head_recruit_feedback, jc.head_recruit_note,
                       s.status AS current_status, s.timestamp AS status_date
                FROM jr_candidates jc
                LEFT JOIN "Candidate Profile" cp ON cp.candidate_id = jc.candidate_id
                LEFT JOIN LATERAL (SELECT status, timestamp FROM status_log sl WHERE sl.jr_candidate_id = jc.jr_candidate_id
                                   ORDER BY log_id DESC LIMIT 1) s ON true
                WHERE jc.jr_id = ${sqlText(a.jr_id)}
                ORDER BY jc.rank NULLS LAST, jc.jr_candidate_id`, 0, 5000)).rows;
        } catch (e: any) {
            return fail(e.message);
        }

        const statusCounts: Record<string, number> = {};
        for (const r of rowsAll) statusCounts[r.current_status ?? "Unknown"] = (statusCounts[r.current_status ?? "Unknown"] ?? 0) + 1;
        const filtered = a.status ? rowsAll.filter((r) => r.current_status === a.status) : rowsAll;

        const pageRows = filtered.slice(a.offset, a.offset + a.limit).map((r) => ({
            ...r,
            candidate_url: links.candidate(r.candidate_id),
            url: links.jrCandidate(r.jr_candidate_id, a.jr_id),
        }));
        return ok({
            url: links.jr(a.jr_id),
            jr: jrRes.data,
            status_counts: statusCounts,
            total_candidates: rowsAll.length,
            candidates: page(pageRows, filtered.length, a.limit, a.offset),
        });
    },
};

const personShape = z.object({
    name: z.string().optional(),
    linkedin: z.string().optional(),
    email: z.string().optional(),
});
type Person = z.infer<typeof personShape>;

/** Same matching rules as the CSV upload: normalised name, LinkedIn or email. */
async function findExisting(people: Person[]) {
    const names = people.flatMap((p) => (p.name ? [p.name.trim().toLowerCase(), normalizeName(p.name).toLowerCase()] : []));
    const linkedins = people.map((p) => normalizeLinkedIn(p.linkedin ?? "")).filter(Boolean);
    const emails = people.map((p) => normalizeEmail(p.email ?? "")).filter(Boolean);
    const { data, error } = await db.rpc("find_duplicate_candidates", { p_names: names, p_linkedins: linkedins, p_emails: emails }).abortSignal(sig());
    if (error) throw new Error(error.message);
    const found: any[] = data ?? [];

    const statusById = new Map<string, any>();
    if (found.length) {
        const prof = await chunkedIn("Candidate Profile", "candidate_id,candidate_status,photo", "candidate_id", [...new Set(found.map((f) => f.candidate_id))]);
        for (const r of prof) statusById.set(r.candidate_id, r);
    }

    return people.map((p) => {
        const n = p.name ? normalizeName(p.name).toLowerCase() : "";
        const li = normalizeLinkedIn(p.linkedin ?? "").toLowerCase();
        const em = normalizeEmail(p.email ?? "");
        const matches = found
            .map((c) => {
                const on: string[] = [];
                if (n && normalizeName(c.name ?? "").toLowerCase() === n) on.push("name");
                if (li && c.linkedin && normalizeLinkedIn(c.linkedin).toLowerCase() === li) on.push("linkedin");
                if (em && c.email && normalizeEmail(c.email) === em) on.push("email");
                return on.length ? { candidate_id: c.candidate_id, url: links.candidate(c.candidate_id), name: c.name, linkedin: c.linkedin, match_on: on,
                    candidate_status: statusById.get(c.candidate_id)?.candidate_status ?? null } : null;
            })
            .filter(Boolean) as any[];
        return {
            input: p,
            in_db: matches.length > 0,
            confidence: matches.some((m) => m.match_on.includes("linkedin") || m.match_on.includes("email")) ? "strong" : matches.length ? "name_only" : "none",
            matches,
        };
    });
}

export const checkCandidatesExist = {
    name: "check_candidates_exist",
    annotations: READ,
    config: {
        title: "Check whether people are already in the database",
        description:
            "De-duplicate people (e.g. found on the web) against our candidates by LinkedIn URL, email or name — same " +
            "rules as the CSV upload. Returns per person: in_db, confidence (strong = LinkedIn/email match, name_only = " +
            "same name, verify) and matching candidate_ids with labels. Always run this before import_linkedin_profiles.",
        inputSchema: z.object({ people: z.array(personShape).min(1).max(300) }),
    },
    handler: async ({ people }: { people: Person[] }) => {
        try {
            const results = await findExisting(people);
            return ok({ checked: results.length, in_db: results.filter((r) => r.in_db).length, results });
        } catch (e: any) {
            return fail(e.message);
        }
    },
};

// ─────────────────────────────── Generic writes (preview → commit) ───────────────────────────────

/** Tables with a "who" column we fill automatically with the actor label. */
const WHO_ON_INSERT: Record<string, string[]> = {
    status_log: ["updated_by", "updated_By"],
    jr_candidates: ["added_by"],
    reference_checks: ["checked_by"],
    "Candidate Profile": ["created_by"],
    job_requisitions: ["create_by"],
    employment_record: ["create_by"],
    candidate_cg_profile: ["updated_by"],
    company_cg_mapping: ["mapped_by"],
};
const WHO_ON_UPDATE: Record<string, string[]> = {
    candidate_cg_profile: ["updated_by"],
};

function stampWho(table: string, op: string, set?: Record<string, any> | null, rows?: Record<string, any>[] | null) {
    const label = currentActor().label;
    if (op === "insert" && rows && WHO_ON_INSERT[table]) {
        rows = rows.map((r) => {
            const out = { ...r };
            for (const c of WHO_ON_INSERT[table]) if (out[c] == null || out[c] === "") out[c] = label;
            return out;
        });
    }
    if (op === "update" && set) {
        set = { ...set };
        for (const c of WHO_ON_UPDATE[table] ?? []) if (!(c in set)) set[c] = label;
        if (table === "Candidate Profile" && !("modify_date" in set)) set.modify_date = new Date().toISOString();
    }
    return { set, rows };
}

function summarizeRows(rows: any[], focus: string[]) {
    const idCols = (r: any) => Object.keys(r).filter((k) => /(^id$|_id$|^name$|^status$)/.test(k)).slice(0, 4);
    return rows.slice(0, 20).map((r) => {
        const keep = new Set([...idCols(r), ...focus]);
        const out: Record<string, any> = {};
        for (const k of keep) if (k in r) out[k] = r[k];
        return out;
    });
}

const writeArgs = {
    table: z.string().describe("Exact table name in public schema, e.g. 'Candidate Profile', 'reference_checks'"),
    op: z.enum(["update", "insert", "delete"]),
    where: z.string().optional().describe("SQL condition for update/delete, columns unqualified, e.g. \"candidate_id = 'C00123'\""),
    set: z.record(z.string(), z.any()).optional().describe("For update: {column: newValue}"),
    rows: z.array(z.record(z.string(), z.any())).optional().describe("For insert: [{column: value}, ...]"),
    reason: z.string().describe("Why — in the user's words; stored in the audit log"),
};

export const previewWrite = {
    name: "preview_write",
    annotations: READ, // runs the change inside a transaction and rolls it back — nothing is saved
    config: {
        title: "Preview a data change (nothing is saved)",
        description:
            "Step 1 of every generic change (update / insert / delete on any table). Runs the change in a transaction, " +
            "captures before/after rows and the row count, then rolls back — nothing is saved. Show the user what will " +
            "change, warn about anything risky, and only after an explicit yes call commit_write with the returned " +
            "preview_id (valid 30 minutes). Prefer add_candidates_to_jr / update_jr_status / set_primary_experience / " +
            "import_linkedin_profiles for those actions. Read get_ats_guide('writing') first.",
        inputSchema: z.object(writeArgs),
    },
    handler: async (a: { table: string; op: string; where?: string; set?: Record<string, any>; rows?: Record<string, any>[]; reason: string }) => {
        if (/^(n8n_configs|mcp_audit_log)$/i.test(a.table.trim())) return fail("That table holds credentials / the audit trail and cannot be changed through the connector.");

        const { set, rows } = stampWho(a.table, a.op, a.set, a.rows);
        const params = { table: a.table, op: a.op, where: a.where ?? null, set: set ?? null, rows: rows ?? null };

        const { data, error } = await db.rpc("mcp_write", {
            p_table: params.table, p_op: params.op, p_where: params.where, p_set: params.set, p_rows: params.rows,
            p_commit: false, p_expected: null,
        }).abortSignal(sig());
        if (error) return fail(`Preview failed: ${error.message}`);

        const focus = a.op === "update" ? Object.keys(set ?? {}) : [];
        const before = data?.before ?? [];
        const after = data?.after ?? [];
        const expires = new Date(Date.now() + PREVIEW_TTL_MIN * 60_000).toISOString();
        const previewId = await audit({
            tool: "preview_write", action: "preview", target_table: a.table,
            params: { ...params, reason: a.reason },
            affected_rows: data?.affected_rows ?? 0,
            before_data: before.slice(0, 1000), after_data: after.slice(0, 1000),
            status: "preview", preview_expires_at: expires,
        });
        if (!previewId) return fail("Could not store the preview (audit log unavailable) — not safe to continue.");

        const warnings: string[] = [];
        if ((data?.affected_rows ?? 0) === 0) warnings.push("No rows would change — check the WHERE condition.");
        if ((data?.affected_rows ?? 0) > 20) warnings.push(`Bulk change: ${data.affected_rows} rows. Show the user the total and a sample before asking.`);
        if (a.op === "delete") warnings.push("DELETE — rows will be removed permanently (only the audit log keeps a copy).");
        if (a.op === "update") {
            const overwrites = before.filter((r: any) => focus.some((k) => r[k] != null && r[k] !== "" && JSON.stringify(r[k]) !== JSON.stringify((set as any)[k])));
            if (overwrites.length) warnings.push(`${overwrites.length} row(s) already have a different non-empty value that will be overwritten.`);
        }

        return ok({
            preview_id: previewId,
            expires_at: expires,
            table: a.table,
            op: a.op,
            affected_rows: data?.affected_rows ?? 0,
            changes: a.op === "update" ? set : undefined,
            before_sample: summarizeRows(before, focus),
            after_sample: summarizeRows(after, focus),
            warnings,
            next_step: "Show this to the user. Only after they explicitly confirm, call commit_write with this preview_id.",
        });
    },
};

export const commitWrite = {
    name: "commit_write",
    annotations: WRITE_DESTRUCTIVE,
    config: {
        title: "Commit a previewed change",
        description:
            "Step 2: saves a change previously shown with preview_write, after the user explicitly confirmed it. Only the " +
            "same user can commit, within 30 minutes. Fails with 'Conflict' if the data changed since the preview.",
        inputSchema: z.object({ preview_id: z.number().int() }),
    },
    handler: async ({ preview_id }: { preview_id: number }) => {
        const denied = requireWrite();
        if (denied) return denied;
        const actor = currentActor();

        const { data: pv, error } = await db.from("mcp_audit_log").select("*").eq("id", preview_id).maybeSingle();
        if (error) return fail(error.message);
        if (!pv || pv.action !== "preview") return fail(`Preview ${preview_id} not found.`);
        if (pv.actor_email !== actor.email) return fail("This preview belongs to another user.");
        if (pv.status !== "preview") return fail(`Preview ${preview_id} is already ${pv.status}.`);
        if (pv.preview_expires_at && new Date(pv.preview_expires_at) < new Date()) {
            await db.from("mcp_audit_log").update({ status: "expired" }).eq("id", preview_id);
            return fail("Preview expired — run preview_write again and re-confirm with the user.");
        }

        const p = pv.params ?? {};
        // Optimistic concurrency: re-run the preview and make sure the target rows still look exactly as the user saw them.
        if (p.op !== "insert") {
            const { data: now, error: nErr } = await db.rpc("mcp_write", {
                p_table: p.table, p_op: p.op, p_where: p.where, p_set: p.set, p_rows: p.rows, p_commit: false, p_expected: null,
            }).abortSignal(sig());
            if (nErr) return fail(`Re-check failed: ${nErr.message}`);
            const key = (rows: any[]) => JSON.stringify([...(rows ?? [])].map((r) => JSON.stringify(r)).sort());
            if ((pv.before_data?.length ?? 0) < 1000 && key(now?.before) !== key(pv.before_data)) {
                await db.from("mcp_audit_log").update({ status: "conflict", error: "data changed since preview" }).eq("id", preview_id);
                return fail("Conflict: someone changed these rows after your preview. Nothing was saved — run preview_write again and re-confirm with the user.");
            }
        }
        const { data, error: wErr } = await db.rpc("mcp_write", {
            p_table: p.table, p_op: p.op, p_where: p.where, p_set: p.set, p_rows: p.rows,
            p_commit: true, p_expected: pv.affected_rows,
        }).abortSignal(sig());
        if (wErr) {
            await db.from("mcp_audit_log").update({ status: "failed", error: wErr.message }).eq("id", preview_id);
            return fail(`Commit failed: ${wErr.message}`);
        }

        await db.from("mcp_audit_log").update({
            status: "committed", committed_at: new Date().toISOString(), affected_rows: data?.affected_rows,
            before_data: (data?.before ?? []).slice(0, 1000), after_data: (data?.after ?? []).slice(0, 1000),
        }).eq("id", preview_id);

        return ok({ committed: true, preview_id, table: p.table, op: p.op, affected_rows: data?.affected_rows, by: actor.label });
    },
};

// ─────────────────────────────── Pipeline actions ───────────────────────────────

export const addCandidatesToJr = {
    name: "add_candidates_to_jr",
    annotations: WRITE,
    config: {
        title: "Add candidates to a JR",
        description:
            "Adds candidates to a job requisition as 'Pool Candidate' (creates jr_candidates + status_log, stamped with the " +
            "user's name). Blacklisted people are blocked unless include_blacklisted=true (only if the user insists); people " +
            "already in the JR are skipped. Call with confirm=false first, show the preview, then confirm=true after the user agrees.",
        inputSchema: z.object({
            jr_id: z.string(),
            candidate_ids: z.array(z.string()).min(1).max(1000),
            list_type: z.enum(["Longlist", "Top Profile"]).default("Longlist"),
            include_blacklisted: z.boolean().default(false),
            confirm: z.boolean().default(false),
        }),
    },
    handler: async (a: { jr_id: string; candidate_ids: string[]; list_type: string; include_blacklisted: boolean; confirm: boolean }) => {
        if (!isSafeId(a.jr_id)) return fail("Invalid jr_id");
        const ids = [...new Set(a.candidate_ids)];
        const jr = await db.from("job_requisitions").select("jr_id,position_jr,bu,sub_bu,is_active").eq("jr_id", a.jr_id).maybeSingle();
        if (!jr.data) return fail(`JR ${a.jr_id} not found`);

        const [profiles, existing] = await Promise.all([
            chunkedIn("Candidate Profile", "candidate_id,name,candidate_status,blacklist_note", "candidate_id", ids),
            db.from("jr_candidates").select("candidate_id").eq("jr_id", a.jr_id).limit(10000),
        ]);
        const byId = new Map(profiles.map((p: any) => [p.candidate_id, p]));
        const inJr = new Set((existing.data ?? []).map((r: any) => r.candidate_id));
        const notFound = ids.filter((id) => !byId.has(id));
        const already = ids.filter((id) => inJr.has(id));
        const flagged = (label: string) => profiles.filter((p: any) => (p.candidate_status ?? []).includes(label))
            .map((p: any) => ({ candidate_id: p.candidate_id, name: p.name, note: label === "Blacklist" ? p.blacklist_note : undefined }));
        const blacklisted = flagged("Blacklist");
        const willAdd = ids.filter((id) => byId.has(id) && !inJr.has(id) &&
            (a.include_blacklisted || !blacklisted.some((b: any) => b.candidate_id === id)));

        const preview = {
            jr: jr.data, list_type: a.list_type, will_add: willAdd.length,
            already_in_jr: already, not_found: notFound,
            blacklisted, internal_candidates: flagged("Internal Candidate"), over_aged: flagged("Over-aged"),
        };
        if (!a.confirm) return ok({ preview: true, ...preview, next_step: "Show the user; call again with confirm=true after explicit yes." });

        const denied = requireWrite();
        if (denied) return denied;
        if (!willAdd.length) return ok({ added: 0, ...preview });

        const actor = currentActor();
        const res = await bulkAddCandidatesToJR(
            a.jr_id,
            willAdd.map((id) => ({ id, name: (byId.get(id) as any)?.name ?? id })),
            a.list_type, actor.label, a.include_blacklisted,
        );
        await audit({
            tool: "add_candidates_to_jr", action: "write", target_table: "jr_candidates",
            params: { jr_id: a.jr_id, candidate_ids: willAdd, list_type: a.list_type, include_blacklisted: a.include_blacklisted },
            affected_rows: res.added, after_data: res, status: res.success ? "ok" : "failed", error: res.error ?? null,
        });
        if (!res.success) return fail(res.error ?? (res.needsBlacklistConfirm ? "Blacklisted candidates need include_blacklisted=true." : "Add failed"));
        return ok({ added: res.added, duplicates: res.duplicates, by: actor.label, jr_id: a.jr_id });
    },
};

export const updateJrStatus = {
    name: "update_jr_status",
    annotations: WRITE,
    config: {
        title: "Change candidates' status in a JR",
        description:
            "Sets the pipeline status of one or more jr_candidates by writing status_log (the source of truth), stamped " +
            "with the user's name. Status must exist in status_master. 'Successful Placement' must be done in the web app " +
            "(Confirm Placement). Call with confirm=false first to preview current → new, then confirm=true after the user agrees.",
        inputSchema: z.object({
            jr_candidate_ids: z.array(z.number().int()).min(1).max(1000),
            status: z.string(),
            note: z.string().optional(),
            confirm: z.boolean().default(false),
        }),
    },
    handler: async (a: { jr_candidate_ids: number[]; status: string; note?: string; confirm: boolean }) => {
        if (a.status === "Successful Placement") {
            return fail("Successful Placement must be set in the CG-ERS web app via 'Confirm Placement' (it also creates the employment record).");
        }
        const { data: sm } = await db.from("status_master").select("status,stage_order").order("stage_order");
        const target = (sm ?? []).find((s: any) => s.status === a.status);
        if (!target) return fail(`Unknown status '${a.status}'. Valid: ${(sm ?? []).map((s: any) => s.status).join(", ")}`);

        const ids = [...new Set(a.jr_candidate_ids)];
        let current: any[];
        try {
            current = (await readSql(`
                SELECT jc.jr_candidate_id, jc.jr_id, jc.candidate_id, cp.name, s.status AS current_status
                FROM jr_candidates jc
                LEFT JOIN "Candidate Profile" cp ON cp.candidate_id = jc.candidate_id
                LEFT JOIN LATERAL (SELECT status FROM status_log sl WHERE sl.jr_candidate_id = jc.jr_candidate_id ORDER BY log_id DESC LIMIT 1) s ON true
                WHERE jc.jr_candidate_id IN (${ids.join(",")})`, 0, 2000)).rows;
        } catch (e: any) {
            return fail(e.message);
        }
        const found = new Set(current.map((r) => Number(r.jr_candidate_id)));
        const notFound = ids.filter((id) => !found.has(id));
        const order = new Map((sm ?? []).map((s: any) => [s.status, s.stage_order]));
        // Stages 1–8 are the forward pipeline; flag moving an active candidate to an earlier stage.
        const changes = current.map((r) => {
            const from = Number(order.get(r.current_status) ?? 0);
            return {
                ...r, new_status: a.status,
                unchanged: r.current_status === a.status,
                moves_back: from >= 1 && from <= 8 && target.stage_order < from,
            };
        });

        if (!a.confirm) {
            return ok({ preview: true, changes, not_found: notFound, next_step: "Show current → new to the user; call again with confirm=true after explicit yes." });
        }
        const denied = requireWrite();
        if (denied) return denied;

        const toChange = changes.filter((c) => !c.unchanged).map((c) => Number(c.jr_candidate_id));
        if (!toChange.length) return ok({ updated: 0, note: "All already at that status." });
        const actor = currentActor();
        const res = await batchUpdateCandidateStatus(toChange.map(String), a.status, actor.label, a.note ?? "Updated via AI connector");
        await audit({
            tool: "update_jr_status", action: "write", target_table: "status_log",
            params: { jr_candidate_ids: toChange, status: a.status, note: a.note ?? null },
            affected_rows: res.success ? toChange.length : 0, before_data: changes, status: res.success ? "ok" : "failed", error: res.error ?? null,
        });
        if (!res.success) return fail(res.error ?? "Status update failed");
        return ok({ updated: toChange.length, status: a.status, by: actor.label });
    },
};

export const setPrimaryExperienceTool = {
    name: "set_primary_experience",
    annotations: WRITE,
    config: {
        title: "Set a candidate's primary (representative current) job",
        description:
            "Marks one experience as the candidate's primary current job (also sets it Current); the previous primary " +
            "stays Current but loses the flag. confirm=false shows the candidate's current jobs first.",
        inputSchema: z.object({ candidate_id: z.string(), experience_id: z.number().int(), confirm: z.boolean().default(false) }),
    },
    handler: async (a: { candidate_id: string; experience_id: number; confirm: boolean }) => {
        if (!isSafeId(a.candidate_id)) return fail("Invalid candidate_id");
        const { data: exps, error } = await db.from("candidate_experiences")
            .select("id,position,company,is_current_job,is_primary_current,start_date,end_date")
            .eq("candidate_id", a.candidate_id).order("id", { ascending: false });
        if (error) return fail(error.message);
        const target = (exps ?? []).find((e: any) => Number(e.id) === a.experience_id);
        if (!target) return fail(`Experience ${a.experience_id} does not belong to ${a.candidate_id}.`);
        const currentPrimary = (exps ?? []).find((e: any) => e.is_primary_current === true) ?? null;

        if (!a.confirm) return ok({ preview: true, new_primary: target, current_primary: currentPrimary, all_experiences: exps });
        const denied = requireWrite();
        if (denied) return denied;

        const res: any = await setPrimaryExperience(String(a.experience_id), a.candidate_id);
        await audit({
            tool: "set_primary_experience", action: "write", target_table: "candidate_experiences",
            params: a, affected_rows: res?.success ? 1 : 0, before_data: { current_primary: currentPrimary }, after_data: { new_primary: target },
            status: res?.success ? "ok" : "failed", error: res?.error ?? null,
        });
        if (!res?.success) return fail(res?.error ?? "Failed");
        return ok({ done: true, primary: { id: target.id, position: target.position, company: target.company }, by: currentActor().label });
    },
};

// ─────────────────────────────── n8n workflows ───────────────────────────────

export const refreshCandidates = {
    name: "refresh_candidates",
    annotations: WRITE_EXTERNAL,
    config: {
        title: "Refresh candidate profiles from LinkedIn (n8n)",
        description:
            "Sends existing candidates (name + LinkedIn) to the n8n 'Candidate Refresh' workflow, which re-scrapes and " +
            "updates them in the background (results arrive later, not in this call). No limit on count — e.g. every " +
            "candidate of a JR. confirm=false shows who will be sent and who has no LinkedIn URL.",
        inputSchema: z.object({ candidate_ids: z.array(z.string()).min(1).max(5000), confirm: z.boolean().default(false) }),
    },
    handler: async (a: { candidate_ids: string[]; confirm: boolean }) => {
        const ids = [...new Set(a.candidate_ids)];
        const rows = await chunkedIn("Candidate Profile", "candidate_id,name,linkedin", "candidate_id", ids);
        const withLi = rows.filter((r: any) => r.linkedin && String(r.linkedin).toLowerCase().includes("linkedin"));
        const noLi = rows.filter((r: any) => !withLi.includes(r)).map((r: any) => ({ candidate_id: r.candidate_id, name: r.name }));
        const notFound = ids.filter((id) => !rows.some((r: any) => r.candidate_id === id));

        if (!a.confirm) return ok({ preview: true, will_send: withLi.length, no_linkedin: noLi, not_found: notFound });
        const denied = requireWrite();
        if (denied) return denied;
        if (!withLi.length) return fail("None of these candidates has a LinkedIn URL.");

        const actor = currentActor();
        const res = await triggerCandidateRefresh(withLi.map((r: any) => ({ id: r.candidate_id, name: r.name, linkedin: r.linkedin })), actor.label);
        await audit({
            tool: "refresh_candidates", action: "n8n", target_table: "Candidate Profile",
            params: { candidate_ids: withLi.map((r: any) => r.candidate_id) }, affected_rows: withLi.length,
            status: res.success ? "ok" : "failed", error: res.success ? null : (res as any).error,
        });
        if (!res.success) return fail((res as any).error ?? "n8n trigger failed");
        return ok({ sent: withLi.length, skipped_no_linkedin: noLi.length, note: "Refresh runs in n8n in the background; data updates over the next minutes.", by: actor.label });
    },
};

export const importLinkedinProfiles = {
    name: "import_linkedin_profiles",
    annotations: WRITE_EXTERNAL,
    config: {
        title: "Import new people from LinkedIn (n8n / Apify)",
        description:
            "Creates new candidates from LinkedIn profile URLs (e.g. people you found on the web) through the existing CSV " +
            "upload pipeline: dedupes against the DB, reserves candidate_ids, then n8n/Apify scrapes the profiles in the " +
            "background (uses Apify credits). Name + LinkedIn URL required. confirm=false shows who is new vs already in " +
            "the DB. After confirming, the new candidate_ids are returned (data fills in a few minutes later).",
        inputSchema: z.object({
            people: z.array(z.object({ name: z.string().min(1), linkedin: z.string().min(1), email: z.string().optional() })).min(1).max(500),
            batch_name: z.string().optional(),
            confirm: z.boolean().default(false),
        }),
    },
    handler: async (a: { people: { name: string; linkedin: string; email?: string }[]; batch_name?: string; confirm: boolean }) => {
        let checks;
        try {
            checks = await findExisting(a.people);
        } catch (e: any) {
            return fail(e.message);
        }
        const invalid = a.people.filter((p) => !p.linkedin.toLowerCase().includes("linkedin"));
        const existing = checks.filter((c) => c.in_db);
        const fresh = checks.filter((c) => !c.in_db && c.input.linkedin?.toLowerCase().includes("linkedin"));

        if (!a.confirm) {
            return ok({
                preview: true, new_people: fresh.length,
                already_in_db: existing.map((c) => ({ input: c.input, matches: c.matches, confidence: c.confidence })),
                invalid_linkedin: invalid,
                next_step: "Show the user (name_only matches may be different people). Import uses Apify credits. Call again with confirm=true after explicit yes.",
            });
        }
        const denied = requireWrite();
        if (denied) return denied;

        const actor = currentActor();
        const batchName = a.batch_name || `AI import ${new Date().toISOString().slice(0, 10)} (${actor.name})`;
        const res: any = await processCsvUpload(
            a.people.map((p) => ({ Name: p.name, LinkedIn: p.linkedin, Email: p.email ?? "" })),
            actor.label, batchName,
        );
        let logs: any[] = [];
        if (res?.batchId) {
            const { data } = await db.from("csv_upload_logs").select("candidate_id,name,linkedin,status,note").eq("batch_id", res.batchId);
            logs = data ?? [];
        }
        await audit({
            tool: "import_linkedin_profiles", action: "n8n", target_table: "Candidate Profile",
            params: { people: a.people, batch_name: batchName }, affected_rows: res?.newCandidates ?? 0,
            after_data: { batch_id: res?.batchId, logs }, status: res?.success ? "ok" : "failed", error: res?.error ?? null,
        });
        if (!res?.success) return fail(res?.error ?? "Import failed");
        return ok({
            batch_id: res.batchId, new_candidates: res.newCandidates, duplicates: res.duplicates, results: logs,
            note: "Profiles are being scraped by n8n/Apify; details fill in over the next minutes. New candidate_ids can be added to a JR now.",
            by: actor.label,
        });
    },
};

export const getAtsLink = {
    name: "get_ats_link",
    annotations: READ,
    config: {
        title: "Get links to CG-ERS web pages",
        description:
            "Build verified links to pages of the CG-ERS web app so the user can open what you are talking about. " +
            "items[].type: 'candidate' (id = candidate_id), 'jr' (id = jr_id), 'jr_candidate' (id = jr_candidate_id, a person inside a JR), " +
            "'org_chart' (id = upload_id, OR company = company name to search). Every link is checked against the DB first " +
            "(not found → error for that item, never a made-up URL). Org charts: a company can have several charts " +
            "(branch_name) — if a company search returns more than one, ask the user which; with one match you get the link directly. " +
            "Use this after run_sql (which returns ids only). Tools like search_candidates / get_jr already include a 'url' per row.",
        inputSchema: z.object({
            items: z.array(z.object({
                type: z.enum(["candidate", "jr", "jr_candidate", "org_chart"]),
                id: z.string().optional(),
                company: z.string().optional().describe("org_chart only: company name (partial match)"),
            })).min(1).max(100),
        }),
    },
    handler: async ({ items }: { items: { type: "candidate" | "jr" | "jr_candidate" | "org_chart"; id?: string; company?: string }[] }) => {
        const results: any[] = [];
        try {
            for (const it of items) {
                const base = { type: it.type, id: it.id ?? null };
                if (it.type === "org_chart" && !it.id && it.company) {
                    const s = it.company.replace(/[%,()]/g, " ").trim();
                    const { data, error } = await db.from("org_chart_uploads")
                        .select("upload_id,company_name,branch_name,status,modify_date,chart_file")
                        .ilike("company_name", `%${s}%`).order("modify_date", { ascending: false, nullsFirst: false }).limit(20).abortSignal(sig());
                    if (error) { results.push({ ...base, error: error.message }); continue; }
                    const charts = (data ?? []).map((u: any) => ({ ...u, url: links.orgChart(u.upload_id) }));
                    results.push(charts.length === 1
                        ? { type: it.type, id: charts[0].upload_id, found: true, ...charts[0] }
                        : { ...base, found: charts.length > 0, multiple: charts.length > 1, charts,
                            note: charts.length ? "Several charts match — ask the user which one." : `No org chart for company matching '${it.company}'. Browse: ${links.orgChartList()}` });
                    continue;
                }
                if (!it.id || !isSafeId(it.id)) { results.push({ ...base, error: "Missing or invalid id" }); continue; }

                if (it.type === "candidate") {
                    const { data } = await db.from("Candidate Profile").select("candidate_id,name").eq("candidate_id", it.id).maybeSingle().abortSignal(sig());
                    results.push(data ? { ...base, found: true, name: data.name, url: links.candidate(it.id) } : { ...base, found: false });
                } else if (it.type === "jr") {
                    const { data } = await db.from("job_requisitions").select("jr_id,position_jr").eq("jr_id", it.id).maybeSingle().abortSignal(sig());
                    results.push(data ? { ...base, found: true, position: data.position_jr, url: links.jr(it.id) } : { ...base, found: false });
                } else if (it.type === "jr_candidate") {
                    const n = Number(it.id);
                    const { data } = Number.isInteger(n)
                        ? await db.from("jr_candidates").select("jr_candidate_id,jr_id,candidate_id").eq("jr_candidate_id", n).maybeSingle().abortSignal(sig())
                        : { data: null };
                    results.push(data
                        ? { ...base, found: true, jr_id: data.jr_id, candidate_id: data.candidate_id, url: links.jrCandidate(n, data.jr_id) }
                        : { ...base, found: false });
                } else {
                    const { data } = await db.from("org_chart_uploads").select("upload_id,company_name,branch_name,status,modify_date,chart_file").eq("upload_id", it.id).maybeSingle().abortSignal(sig());
                    results.push(data ? { ...base, found: true, ...data, url: links.orgChart(it.id) } : { ...base, found: false });
                }
            }
        } catch (e: any) {
            return fail(e.message);
        }
        return ok({ results });
    },
};

export const tools = [
    getAtsGuide, getPlaybook,
    runSql, searchCandidates, getCandidateProfile, listJrs, getJr, checkCandidatesExist, getAtsLink,
    previewWrite, commitWrite,
    addCandidatesToJr, updateJrStatus, setPrimaryExperienceTool,
    refreshCandidates, importLinkedinProfiles,
];
