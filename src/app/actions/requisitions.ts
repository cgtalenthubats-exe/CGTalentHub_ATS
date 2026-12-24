"use server";

import { adminAuthClient } from "@/lib/supabase/admin";
import { JobRequisition, DashboardStats } from "@/types/requisition";
import { getCurrentUserRealName } from "./user-actions";
import { generateAndStoreJDPdf } from "@/lib/jd-pdf";

/**
 * Keeps `generated_jd_file` in sync whenever a JR is saved without a real
 * uploaded file: generates a PDF from the JD text and stores its URL — kept in
 * a column separate from `feedback_file` on purpose, since `feedback_file` is
 * what triggerJRWebhook() forwards to the n8n "Job Description" workflow, and
 * this auto-generated stand-in must never be mistaken there for a real upload.
 * If a real file exists, clears any stale generated PDF instead. Fire-and-forget
 * — never blocks the JR save.
 */
function syncGeneratedJDPdf(jrId: string, data: any) {
    const supabase = adminAuthClient;
    if (!data.feedback_file && data.job_description) {
        generateAndStoreJDPdf(
            { jrId, title: data.position_jr, bu: data.bu, subBu: data.sub_bu, jrType: data.jr_type },
            data.job_description
        )
            .then(url => (supabase.from('job_requisitions') as any).update({ generated_jd_file: url }).eq('jr_id', jrId))
            .catch(e => console.error("Failed to generate JD PDF:", e));
    } else if (data.feedback_file) {
        (supabase.from('job_requisitions') as any).update({ generated_jd_file: null }).eq('jr_id', jrId)
            .then(() => {}, (e: any) => console.error("Failed to clear stale generated JD PDF:", e));
    }
}

export async function getJobRequisitions(): Promise<JobRequisition[]> {
    const supabase = adminAuthClient;
    const { data, error } = await supabase
        .from('job_requisitions')
        .select('*')
        .order('created_at', { ascending: false });

    if (error) {
        console.error("Error fetching JRs:", error);
        return [];
    }

    return mapRowsToJRs(data);
}

function mapRowsToJRs(data: any[]): JobRequisition[] {
    return data.map((row: any) => ({
        id: row.jr_id,
        job_title: row.position_jr || "Untitled Position",
        title: row.position_jr || "Untitled Position",
        hiring_manager_id: row.hiring_manager_id || "",
        hiring_manager_name: row.hiring_manager_name || "Unknown",
        department: row.sub_bu || "General",
        division: row.bu || "Corporate",
        status: "Open",
        headcount_total: row.headcount || 1,
        headcount_hired: row.hired_count || 0,
        opened_date: row.request_date,
        is_active: row.is_active || null,
        location: row.location || "Bangkok",
        created_at: row.created_at || new Date().toISOString(),
        updated_at: row.updated_at || new Date().toISOString(),
        jr_type: row.jr_type || "New",
        created_by: row.create_by || "System",
        original_jr_id: row.original_jr_id || "",
        job_description: row.job_description || "",
        feedback_file: row.feedback_file || "",
        closed_date: row.closed_date || null,
        jr_note: row.jr_note || null,
        critical_focus: row.critical_focus || null,
        budget_min: toBudget(row.budget_min),
        budget_max: toBudget(row.budget_max),
        budget_note: row.budget_note || null,
    }));
}

/**
 * Optimized consolidated fetch for JR Selection Dialog
 * Reduces 5 calls to 1.
 */
export async function getJRSelectionData() {
    return getJRSelectionDataLean();
}

/**
 * Lean version of JR fetching for selection dialog.
 * Excludes heavy fields like job_description and feedback_file.
 */
export async function getJRSelectionDataLean() {
    console.log("Fetching JR selection data...");
    const supabase = adminAuthClient;
    // Use select(*) to avoid column name mismatches, but we won't send everything back.
    const { data, error } = await supabase
        .from('job_requisitions')
        .select('*')
        .order('created_at', { ascending: false });

    if (error) {
        console.error("Error fetching JRs:", error);
        return { jrs: [], options: { positions: [], divisions: [], subDivisions: [], originalJrs: [] } };
    }

    if (!data || data.length === 0) {
        console.warn("No JRs found in table.");
        return { jrs: [], options: { positions: [], divisions: [], subDivisions: [], originalJrs: [] } };
    }

    // Mapping to lightweight objects to avoid sending heavy fields over the wire.
    const jrs: JobRequisition[] = data.map((row: any) => ({
        id: row.jr_id,
        title: row.position_jr || "Untitled Position",
        job_title: row.position_jr || "Untitled Position",
        department: row.sub_bu || "General",
        division: row.bu || "Corporate",
        status: "Open",
        opened_date: row.request_date,
        is_active: row.is_active || null,
        created_by: row.create_by || "System",
        hiring_manager_id: "",
        headcount_total: 1,
        headcount_hired: 0,
        created_at: row.created_at,
        updated_at: row.updated_at,
        jr_type: row.jr_type || "New",
        closed_date: row.closed_date || null,
    }));

    const positions = [...new Set(jrs.map(j => j.title).filter(Boolean))].sort();
    const divisions = [...new Set(jrs.map(j => j.division).filter(Boolean))].sort();
    const subDivisions = [...new Set(jrs.map(j => j.department).filter(Boolean))].sort();
    const originalJrs = [...new Set(jrs.map(j => j.id).filter(Boolean))].sort();

    console.log(`Sending ${jrs.length} lightweight JRs to client.`);

    return {
        jrs,
        options: {
            positions,
            divisions,
            subDivisions,
            originalJrs
        }
    };
}


const toBudget = (v: any): number | null => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

// The budget is internal to the ATS — don't leak the new fields into the n8n JR webhook payload.
const withoutBudget = (data: any) => {
    const { budget_min, budget_max, budget_note, ...rest } = data || {};
    return rest;
};

// Fetch Single JR by ID
export async function getRequisition(id: string): Promise<JobRequisition | null> {
    const supabase = adminAuthClient;
    const { data, error } = await supabase
        .from('job_requisitions')
        .select(`*`)
        .eq('jr_id', id)
        .single();

    if (error || !data) return null;

    const row = data as any;

    return {
        id: row.jr_id,
        job_title: row.position_jr || "Untitled",
        title: row.position_jr || "Untitled",
        hiring_manager_id: row.hiring_manager_id || "",
        hiring_manager_name: row.hiring_manager_name || "Unknown", // Would need join usually
        department: row.sub_bu || "General",
        division: row.bu || "Corporate",
        status: "Open",
        headcount_total: row.headcount || 1,
        headcount_hired: row.hired_count || 0,
        opened_date: row.request_date,
        is_active: row.is_active || null,
        location: row.location,
        created_at: row.created_at || new Date().toISOString(),
        updated_at: row.updated_at || new Date().toISOString(),
        jr_type: row.jr_type || "New",
        original_jr_id: row.original_jr_id || "",
        job_description: row.job_description || "",
        feedback_file: row.feedback_file || "",
        closed_date: row.closed_date || null,
        jr_note: row.jr_note || null,
        critical_focus: row.critical_focus || null,
        budget_min: toBudget(row.budget_min),
        budget_max: toBudget(row.budget_max),
        budget_note: row.budget_note || null,
    };
}


function normalizeStatus(status: string): 'Open' | 'Closed' | 'On Hold' | 'Draft' {
    return 'Open'; // Defaulting all to Open as per deprecation of is_active
}

export async function getJRStats(): Promise<DashboardStats> {
    // Mocking stats for now until table structure for candidates/logs is confirmed deep enough
    return {
        total_jrs: 45,
        active_jrs: 32,
        total_candidates: 1250,
        avg_aging_days: 18,
        candidates_by_status: [
            { status: 'Pool', count: 450 },
            { status: 'Screen', count: 320 },
            { status: 'Interview', count: 180 },
            { status: 'Offer', count: 50 },
            { status: 'Hired', count: 220 },
            { status: 'Rejected (by candidate)', count: 30 },
        ],
        aging_by_stage: [
            { stage: 'Pool', days: 5 },
            { stage: 'Screen', days: 3 },
            { stage: 'Interview', days: 12 },
            { stage: 'Offer', days: 4 },
        ]
    };
}

// Fetch Distinct Values for Dropdowns
export async function getDistinctFieldValues(field: string): Promise<string[]> {
    const supabase = adminAuthClient;
    // Helper to get distinct values from existing records
    const { data, error } = await supabase
        .from('job_requisitions')
        .select(field)
        .order(field, { ascending: true });

    if (error) {
        console.error(`Error fetching distinct ${field}:`, error);
        return [];
    }

    if (!data) return [];

    // Extract, Filter Nulls/Duplicates
    const values = data.map((row: any) => row[field]).filter((v: any) => v).map((v: any) => String(v));
    return [...new Set(values)];
}

// Resolves what closed_date should become when is_active changes to/from 'Closed'.
// Returns undefined when the caller shouldn't touch closed_date at all (no relevant transition).
async function resolveClosedDateOnStatusChange(supabase: any, jrId: string, newIsActive: string | null | undefined): Promise<string | null | undefined> {
    if (!newIsActive) return undefined;

    const { data: current } = await supabase
        .from('job_requisitions')
        .select('is_active')
        .eq('jr_id', jrId)
        .single();

    const prevActive = current?.is_active || 'Active';
    if (newIsActive === 'Closed' && prevActive !== 'Closed') {
        return new Date().toISOString(); // Freeze aging as of now
    }
    if (newIsActive !== 'Closed' && prevActive === 'Closed') {
        return null; // Reopened — aging resumes counting to `now` again
    }
    return undefined; // No relevant transition, leave closed_date as-is
}

// Lightweight quick-edit for the Status (is_active) column — no n8n webhook, no other fields touched.
export async function updateJobRequisitionStatus(jrId: string, isActive: 'Active' | 'Inactive' | 'Closed'): Promise<{ success: boolean; error?: string }> {
    const supabase = adminAuthClient;

    const closedDate = await resolveClosedDateOnStatusChange(supabase, jrId, isActive);
    const updatePayload: any = { is_active: isActive };
    if (closedDate !== undefined) updatePayload.closed_date = closedDate;

    const { error } = await (supabase
        .from('job_requisitions') as any)
        .update(updatePayload)
        .eq('jr_id', jrId);

    if (error) return { success: false, error: error.message };
    return { success: true };
}

// Simple standalone note field per JR (jr_note) — used by the Note column/dialog on JR Table + Manage pages.
export async function updateJRNote(jrId: string, note: string): Promise<{ success: boolean; error?: string }> {
    const supabase = adminAuthClient;
    const { error } = await (supabase
        .from('job_requisitions') as any)
        .update({ jr_note: note })
        .eq('jr_id', jrId);

    if (error) return { success: false, error: error.message };
    return { success: true };
}

// JR priority flag (critical_focus) — quick-edit from JR Table / Pending Tasks, no n8n webhook.
export async function updateJRCriticalFocus(jrId: string, value: 'Critical role' | null): Promise<{ success: boolean; error?: string }> {
    const supabase = adminAuthClient;
    const { error } = await (supabase
        .from('job_requisitions') as any)
        .update({ critical_focus: value })
        .eq('jr_id', jrId);

    if (error) return { success: false, error: error.message };
    return { success: true };
}

export async function updateJobRequisition(jrId: string, data: any, isFileUpdated: boolean = false): Promise<{ success: boolean; data?: JobRequisition; error?: string }> {
    const supabase = adminAuthClient;

    try {
        const closedDate = await resolveClosedDateOnStatusChange(supabase, jrId, data.is_active);

        const updatePayload: any = {
            position_jr: data.position_jr,
            bu: data.bu,
            sub_bu: data.sub_bu,
            jr_type: data.jr_type,
            original_jr_id: data.original_jr_id || null,
            job_description: data.job_description,
            feedback_file: data.feedback_file,
            create_by: data.create_by,
            is_active: data.is_active,
            request_date: data.request_date,
        };
        if (closedDate !== undefined) updatePayload.closed_date = closedDate;
        if ("budget_min" in data || "budget_max" in data || "budget_note" in data) {
            updatePayload.budget_min = toBudget(data.budget_min);
            updatePayload.budget_max = toBudget(data.budget_max);
            updatePayload.budget_note = data.budget_note || null;
        }

        const { data: updated, error: updateError } = await (supabase
            .from('job_requisitions') as any)
            .update(updatePayload)
            .eq('jr_id', jrId)
            .select()
            .single();

        if (updateError) {
            console.error("Error updating JR Detail:", updateError);
            return { success: false, error: updateError.message };
        }

        // --- Trigger Webhook ---
        const { triggerJRWebhook } = await import("./n8n-actions");
        triggerJRWebhook(jrId, withoutBudget(data), 'update', isFileUpdated).catch(e => console.error("Failed to trigger JR Webhook (Update):", e));
        syncGeneratedJDPdf(jrId, data);

        const updatedData = updated as any;

        return {
            success: true,
            data: {
                id: updatedData.jr_id,
                job_title: updatedData.position_jr,
                title: updatedData.position_jr,
                hiring_manager_id: updatedData.hiring_manager_id || "",
                hiring_manager_name: updatedData.create_by || "Unknown",
                department: updatedData.sub_bu,
                division: updatedData.bu,
                status: "Open",
                headcount_total: updatedData.headcount || 1,
                headcount_hired: updatedData.hired_count || 0,
                opened_date: updatedData.request_date,
                is_active: updatedData.is_active || null,
                location: updatedData.location || "Bangkok",
                created_at: updatedData.created_at,
                updated_at: updatedData.updated_at,
                jr_type: updatedData.jr_type || "New",
                original_jr_id: updatedData.original_jr_id || "",
                job_description: updatedData.job_description || "",
                feedback_file: updatedData.feedback_file || "",
                closed_date: updatedData.closed_date || null,
                jr_note: updatedData.jr_note || null,
                critical_focus: updatedData.critical_focus || null,
                budget_min: toBudget(updatedData.budget_min),
                budget_max: toBudget(updatedData.budget_max),
                budget_note: updatedData.budget_note || null,
            }
        };
    } catch (e: any) {
        console.error("Update JR Failed Exception", e);
        return { success: false, error: e.message || String(e) };
    }
}

export async function createJobRequisition(data: any): Promise<JobRequisition | null> {
    const supabase = adminAuthClient;

    try {
        // 1. Generate Running ID using `jr_number` integer column
        // We check BOTH jr_number and jr_id strings to find the true max
        const { data: allJrs } = await supabase
            .from('job_requisitions')
            .select('jr_number, jr_id')
            .order('jr_id', { ascending: false })
            .limit(10); // Check top 10 string IDs to be very safe

        let maxNumFound = 0;
        if (allJrs && allJrs.length > 0) {
            allJrs.forEach((row: any) => {
                // Check jr_number column first
                if (row.jr_number && typeof row.jr_number === 'number') {
                    if (row.jr_number > maxNumFound) maxNumFound = row.jr_number;
                }
                // Also parse from jr_id string case-insensitively
                if (row.jr_id && typeof row.jr_id === 'string' && row.jr_id.toUpperCase().startsWith('JR')) {
                    const numPart = row.jr_id.toUpperCase().replace('JR', '');
                    const parsed = parseInt(numPart);
                    if (!isNaN(parsed) && parsed > maxNumFound) maxNumFound = parsed;
                }
            });
        }

        const nextNum = maxNumFound + 1;
        // Format: JRxxxxxx (Back to 6 digits as confirmed)
        const nextId = `JR${nextNum.toString().padStart(6, '0')}`;

        // 2. Insert Data
        // Mapping form data to DB schema
        const insertPayload = {
            jr_id: nextId,           // Key
            jr_number: nextNum,      // Helper for ordering/generation

            // Core Fields
            position_jr: data.position_jr,
            bu: data.bu,
            sub_bu: data.sub_bu,
            jr_type: data.jr_type,   // 'New' or 'Replacement'
            original_jr_id: data.original_jr_id || null, // If Replacement

            // Other Fields
            request_date: data.request_date, // User selected date
            job_description: data.job_description,
            feedback_file: data.feedback_file,
            create_by: data.create_by || await getCurrentUserRealName(),
            is_active: data.is_active || 'Active',

            // Salary budget (optional, ฿/month)
            budget_min: toBudget(data.budget_min),
            budget_max: toBudget(data.budget_max),
            budget_note: data.budget_note || null,

            // Defaults
            created_at: new Date().toISOString()
        };

        const { data: inserted, error: insertError } = await supabase
            .from('job_requisitions')
            .insert(insertPayload as any)
            .select()
            .single();

        if (insertError) {
            console.error("Error inserting JR:", insertError);
            throw insertError;
        }

        // --- Trigger Webhook ---
        const { triggerJRWebhook } = await import("./n8n-actions");
        triggerJRWebhook(nextId, withoutBudget(data), 'create').catch(e => console.error("Failed to trigger JR Webhook (Create):", e));
        syncGeneratedJDPdf(nextId, data);

        const insertedData = inserted as any;

        // Return mapped object for UI
        return {
            id: insertedData.jr_id,
            job_title: insertedData.position_jr,
            title: insertedData.position_jr,
            hiring_manager_id: "",
            hiring_manager_name: insertedData.create_by, // Use create_by as owner context
            department: insertedData.sub_bu,
            division: insertedData.bu,
            status: 'Open',
            headcount_total: 1, // Default to 1 as per user implication
            headcount_hired: 0,
            opened_date: insertedData.request_date,
            is_active: insertedData.is_active || 'Active',
            location: "Bangkok",
            created_at: insertedData.created_at,
            updated_at: insertedData.created_at,
            jr_type: insertedData.jr_type || "New",
            budget_min: toBudget(insertedData.budget_min),
            budget_max: toBudget(insertedData.budget_max),
            budget_note: insertedData.budget_note || null,
        };

    } catch (e) {
        console.error("Create JR Failed", e);
        return null;
    }
}

// New helper to fetch ALL candidate statuses for client-side aggregation
// Returns just key fields to minimize payload
// New helper to fetch ALL candidate statuses for client-side aggregation
// Returns just key fields to minimize payload
// New helper to fetch ALL candidate statuses and logs for client-side aggregation
export async function getAllCandidatesSummary(): Promise<{
    jr_id: string;
    jr_candidate_id: string;
    status: string;
    logs: { status: string; timestamp: string; log_id: number }[]
}[]> {
    const supabase = adminAuthClient;
    try {
        // 1. Fetch all JR Candidates
        let candidateMap: Record<string, string> = {}; // jr_candidate_id -> jr_id
        let from = 0;
        const step = 1000;
        let more = true;

        while (more) {
            const { data, error } = await supabase
                .from('jr_candidates')
                .select('jr_candidate_id, jr_id')
                .range(from, from + step - 1);

            if (error) break;

            if (data && data.length > 0) {
                data.forEach((d: any) => {
                    if (d.jr_candidate_id) candidateMap[String(d.jr_candidate_id)] = d.jr_id;
                });
                if (data.length < step) more = false;
                else from += step;
            } else more = false;
        }

        // 2. Fetch ALL Status Logs
        let logsMap: Record<string, { status: string; timestamp: string; log_id: number }[]> = {};
        from = 0;
        more = true;

        while (more) {
            const { data, error } = await supabase
                .from('status_log')
                .select('jr_candidate_id, status, log_id, timestamp')
                .range(from, from + step - 1);

            if (error) break;

            if (data && data.length > 0) {
                const logs = data as any[];
                for (const log of logs) {
                    const cid = String(log.jr_candidate_id);
                    if (!logsMap[cid]) logsMap[cid] = [];
                    logsMap[cid].push({
                        status: log.status,
                        timestamp: log.timestamp,
                        log_id: typeof log.log_id === 'number' ? log.log_id : parseInt(log.log_id)
                    });
                }
                if (data.length < step) more = false;
                else from += step;
            } else more = false;
        }

        // 3. Merge & Result
        const results: any[] = [];
        Object.keys(candidateMap).forEach(cid => {
            const jr_id = candidateMap[cid];
            const cLogs = logsMap[cid] || [];

            // Ascending order for the aging (time-between-stages) calculation done by callers.
            const sortedLogs = [...cLogs].sort((a, b) => a.log_id - b.log_id);

            // Current status must match getLatestStatus() in jr-candidates.ts (the source of truth
            // used by CandidateList/JR Manage) — sort by timestamp desc, log_id desc as tiebreaker.
            // A plain log_id-ascending "take the last one" can disagree with that when timestamps
            // aren't perfectly monotonic with log_id, producing mismatched counts vs. the drill-down.
            let currentStatus = "Pool Candidate";
            if (sortedLogs.length > 0) {
                const byRecency = [...sortedLogs].sort((a, b) => {
                    const dateA = new Date(a.timestamp).getTime();
                    const dateB = new Date(b.timestamp).getTime();
                    if (dateA !== dateB && !isNaN(dateA) && !isNaN(dateB)) return dateB - dateA;
                    return b.log_id - a.log_id;
                });
                currentStatus = byRecency[0].status;
            }

            if (jr_id) {
                results.push({
                    jr_id,
                    jr_candidate_id: cid,
                    status: currentStatus,
                    logs: sortedLogs
                });
            }
        });

        return results;

    } catch (e) {
        console.error("Get Candidates Summary Failed", e);
        return [];
    }
}

export async function getUserProfiles(): Promise<{ email: string; real_name: string }[]> {
    const supabase = adminAuthClient;
    const { data, error } = await supabase
        .from('user_profiles')
        .select('email, real_name');

    if (error) {
        console.error("Fetch Profiles Error:", error);
        return [];
    }
    return data || [];
}


export async function getAgingSummary(): Promise<number> {
    const supabase = adminAuthClient;
    const { data: activeJrDates } = await supabase
        .from('job_requisitions')
        .select('request_date');

    let avgAging = 0;
    if (activeJrDates && activeJrDates.length > 0) {
        const dates = activeJrDates as any[];
        const now = new Date().getTime();
        const totalDays = dates.reduce((acc, curr) => {
            const d = new Date(curr.request_date).getTime();
            return acc + (isNaN(d) ? 0 : (now - d));
        }, 0);
        avgAging = Math.round((totalDays / dates.length) / (1000 * 3600 * 24));
    }
    return avgAging;
}


export async function copyJobRequisition(
    sourceJrId: string,
    newJrData: Partial<JobRequisition>,
    options?: { preserveDates?: boolean }
): Promise<{ success: boolean; newJrId?: string; error?: string }> {
    const supabase = adminAuthClient;
    const preserveDates = options?.preserveDates ?? false;

    try {
        // 1. Get Next JR ID
        const { data: allJrs } = await supabase
            .from('job_requisitions')
            .select('jr_number, jr_id')
            .order('jr_id', { ascending: false })
            .limit(5);

        let maxNumFound = 0;
        if (allJrs && allJrs.length > 0) {
            allJrs.forEach((row: any) => {
                if (row.jr_number && typeof row.jr_number === 'number') {
                    if (row.jr_number > maxNumFound) maxNumFound = row.jr_number;
                }
                if (row.jr_id && typeof row.jr_id === 'string' && row.jr_id.toUpperCase().startsWith('JR')) {
                    const numPart = row.jr_id.toUpperCase().replace('JR', '');
                    const parsed = parseInt(numPart);
                    if (!isNaN(parsed) && parsed > maxNumFound) maxNumFound = parsed;
                }
            });
        }
        const nextNum = maxNumFound + 1;
        const newJrId = `JR${nextNum.toString().padStart(6, '0')}`;

        // 2. When preserving dates, the new JR opens on the same request_date as the source
        // (instead of today) — so its JR-level aging reflects the original timeline.
        let sourceRequestDate: string | null = null;
        if (preserveDates) {
            const { data: sourceJrRow } = await supabase
                .from('job_requisitions')
                .select('request_date')
                .eq('jr_id', sourceJrId)
                .single();
            sourceRequestDate = (sourceJrRow as any)?.request_date || null;
        }

        // 3. Insert New JR
        const insertPayload = {
            jr_id: newJrId,
            jr_number: nextNum,
            position_jr: newJrData.job_title,
            bu: newJrData.division,
            sub_bu: newJrData.department,
            jr_type: 'New',
            request_date: (preserveDates && sourceRequestDate) ? sourceRequestDate : new Date().toISOString().split('T')[0],
            create_by: newJrData.created_by || "System (Copy)",
            created_at: new Date().toISOString()
        };

        const { error: insertError } = await supabase
            .from('job_requisitions')
            .insert(insertPayload as any);

        if (insertError) throw insertError;

        // B. Copy Candidates
        const { data: sourceCandidates } = await supabase
            .from('jr_candidates')
            .select('candidate_id, jr_candidate_id')
            .eq('jr_id', sourceJrId);

        if (sourceCandidates && sourceCandidates.length > 0) {
            // Get Max IDs
            const { data: maxJrc } = await supabase
                .from('jr_candidates')
                .select('jr_candidate_id')
                .order('jr_candidate_id', { ascending: false })
                .limit(1)
                .maybeSingle();

            let nextJrcId = 1;
            if (maxJrc && (maxJrc as any).jr_candidate_id) nextJrcId = parseInt((maxJrc as any).jr_candidate_id) + 1;

            const { data: maxLog } = await supabase
                .from('status_log')
                .select('log_id')
                .order('log_id', { ascending: false })
                .limit(1)
                .maybeSingle();

            let nextLogId = 1;
            if (maxLog && (maxLog as any).log_id) nextLogId = parseInt((maxLog as any).log_id) + 1;

            const now = new Date();
            const timestampStr = `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
            const actor = newJrData.created_by || 'System (Copy)';

            const jrcInserts: any[] = [];
            const logInserts: any[] = [];
            const cands = sourceCandidates as any[];

            // When preserving dates, fetch the FULL original status_log history for these
            // candidates so it can be cloned as-is (same statuses, same timestamps).
            let sourceLogsByCand: Record<string, { status: string; timestamp: string }[]> = {};
            if (preserveDates) {
                const sourceJrcIds = cands.map(c => c.jr_candidate_id);
                const { data: sourceLogs } = await supabase
                    .from('status_log')
                    .select('jr_candidate_id, status, timestamp, log_id')
                    .in('jr_candidate_id', sourceJrcIds);

                (sourceLogs as any[] || []).forEach(log => {
                    const cid = String(log.jr_candidate_id);
                    if (!sourceLogsByCand[cid]) sourceLogsByCand[cid] = [];
                    sourceLogsByCand[cid].push({ status: log.status, timestamp: log.timestamp });
                });
            }

            for (const cand of cands) {
                const newJrcId = nextJrcId;

                if (preserveDates) {
                    const originalLogs = sourceLogsByCand[String(cand.jr_candidate_id)] || [];

                    if (originalLogs.length > 0) {
                        // Clone every original log entry verbatim under the new jr_candidate_id.
                        originalLogs.forEach(log => {
                            logInserts.push({
                                log_id: nextLogId,
                                jr_candidate_id: newJrcId,
                                status: log.status,
                                updated_By: actor,
                                updated_by: actor,
                                timestamp: log.timestamp
                            });
                            nextLogId++;
                        });

                        // Latest status = whatever the candidate had reached in the source JR
                        // (same recency-then-log_id tiebreak used elsewhere for "current status").
                        const byRecency = [...originalLogs].sort((a, b) => {
                            const dateA = new Date(a.timestamp).getTime();
                            const dateB = new Date(b.timestamp).getTime();
                            if (dateA !== dateB && !isNaN(dateA) && !isNaN(dateB)) return dateB - dateA;
                            return 0; // original log_id ordering already preserved insertion order above
                        });
                        const currentStatus = byRecency[0]?.status || 'Pool Candidate';

                        jrcInserts.push({
                            jr_candidate_id: newJrcId,
                            jr_id: newJrId,
                            candidate_id: cand.candidate_id,
                            temp_status: currentStatus,
                            list_type: 'Longlist',
                            time_stamp: now.toISOString()
                        });

                        nextJrcId++;
                        continue;
                    }
                    // No original logs found — fall through to the fresh-start path below.
                }

                jrcInserts.push({
                    jr_candidate_id: newJrcId,
                    jr_id: newJrId,
                    candidate_id: cand.candidate_id,
                    temp_status: 'Pool Candidate',
                    list_type: 'Longlist',
                    time_stamp: now.toISOString()
                });

                logInserts.push({
                    log_id: nextLogId,
                    jr_candidate_id: newJrcId,
                    status: 'Pool Candidate',
                    updated_By: actor,
                    updated_by: actor,
                    timestamp: timestampStr
                });
                nextLogId++;

                nextJrcId++;
            }

            const chunkSize = 100;
            for (let i = 0; i < jrcInserts.length; i += chunkSize) {
                const chunk = jrcInserts.slice(i, i + chunkSize);
                const { error: e1 } = await supabase.from('jr_candidates').insert(chunk as any);
                if (e1) console.error("Error copy candidates chunk", e1);
            }

            for (let i = 0; i < logInserts.length; i += chunkSize) {
                const chunk = logInserts.slice(i, i + chunkSize);
                const { error: e2 } = await supabase.from('status_log').insert(chunk as any);
                if (e2) console.error("Error copy logs chunk", e2);
            }
        }

        return { success: true, newJrId };

    } catch (e: any) {
        console.error("Copy JR Failed:", e);
        return { success: false, error: e.message };
    }
}

export async function deleteJobRequisition(jrId: string): Promise<{ success: boolean; error?: string }> {
    const supabase = adminAuthClient;

    try {
        // Step 1: Get all jr_candidate_ids for this JR
        const { data: jrCandidates, error: fetchError } = await supabase
            .from('jr_candidates')
            .select('jr_candidate_id')
            .eq('jr_id', jrId);

        if (fetchError) throw new Error('Failed to fetch jr_candidates: ' + fetchError.message);

        const jrCandidateIds = (jrCandidates || []).map((r: any) => r.jr_candidate_id).filter(Boolean);

        // Step 2: Delete status_log for those jr_candidate_ids
        if (jrCandidateIds.length > 0) {
            const chunkSize = 200;
            for (let i = 0; i < jrCandidateIds.length; i += chunkSize) {
                const chunk = jrCandidateIds.slice(i, i + chunkSize);
                const { error: logError } = await supabase
                    .from('status_log')
                    .delete()
                    .in('jr_candidate_id', chunk);
                if (logError) throw new Error('Failed to delete status_log: ' + logError.message);
            }
        }

        // Step 3: Delete jr_candidates
        const { error: jrcError } = await supabase
            .from('jr_candidates')
            .delete()
            .eq('jr_id', jrId);
        if (jrcError) throw new Error('Failed to delete jr_candidates: ' + jrcError.message);

        // Step 4: Delete the Job Requisition itself
        const { error: jrError } = await supabase
            .from('job_requisitions')
            .delete()
            .eq('jr_id', jrId);
        if (jrError) throw new Error('Failed to delete job_requisitions: ' + jrError.message);

        console.log(`[Action] Cascade deleted JR ${jrId}: ${jrCandidateIds.length} jr_candidates + status_logs removed`);
        return { success: true };

    } catch (e: any) {
        console.error('Delete JR Failed:', e);
        return { success: false, error: e.message };
    }
}
