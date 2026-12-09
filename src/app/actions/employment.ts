"use server";

import { adminAuthClient } from "@/lib/supabase/admin";
import { revalidatePath } from "next/cache";
import { syncPlacementProfile } from "./placement-sync";

// PostgREST silently truncates any single select at 1000 rows with no error, so page with
// .range() until a page comes back short. The sort must be stable across round trips or a row
// can fall between two pages: er_number alone isn't unique (and can be null), so
// employment_record_id breaks the ties.
const SUPABASE_PAGE_SIZE = 1000;
const PROFILE_CHUNK_SIZE = 200;

export async function getEmploymentRecords(status?: 'Active' | 'Resigned') {
    const supabase = adminAuthClient;

    const data: any[] = [];
    for (let offset = 0; ; offset += SUPABASE_PAGE_SIZE) {
        let query = supabase
            .from('employment_record')
            .select('*, resignation_reason')
            .order('er_number', { ascending: false })
            .order('employment_record_id', { ascending: false });

        if (status) {
            query = query.eq('hiring_status', status);
        }

        const { data: page, error } = await query.range(offset, offset + SUPABASE_PAGE_SIZE - 1);

        if (error) {
            console.error(`Error fetching ${status} employment records at offset ${offset}:`, error);
            return [];
        }
        if (!page?.length) break;
        data.push(...page);
        if (page.length < SUPABASE_PAGE_SIZE) break;
    }

    // Live-join identity fields from Candidate Profile — name/LinkedIn/DOB should always
    // reflect the current profile, not whatever was captured when this row was written.
    // (Position, BU, salary, etc. stay as stored — those are historical facts about this
    // specific placement, not identity data, and must not drift if the candidate's current
    // role changes later.)
    const records = data;
    if (records.length > 0) {
        const candidateIds = [...new Set(records.map((r: any) => r.candidate_id).filter(Boolean))] as string[];

        // Chunked so a large record set doesn't blow the request URL length; one row per
        // candidate_id, so each chunk stays well under the 1000-row cap.
        const profiles: any[] = [];
        let profileError = false;
        for (let i = 0; i < candidateIds.length; i += PROFILE_CHUNK_SIZE) {
            const { data: chunk, error } = await supabase
                .from('Candidate Profile')
                .select('candidate_id, date_of_birth, name, linkedin')
                .in('candidate_id', candidateIds.slice(i, i + PROFILE_CHUNK_SIZE));
            if (error) { profileError = true; break; }
            profiles.push(...(chunk || []));
        }

        if (!profileError) {
            const profileMap = new Map(profiles.map((p: any) => [p.candidate_id, p]));
            records.forEach((r: any) => {
                const profile = r.candidate_id ? profileMap.get(r.candidate_id) : null;
                r.date_of_birth = profile?.date_of_birth || null;
                if (profile?.name) r.candidate_name = profile.name;
                if (profile?.linkedin) r.linkedIn = profile.linkedin;
            });
        }

        // Company the person joined (employment_record.company_id) -> name for display / the edit dialog.
        const companyIds = [...new Set(records.map((r: any) => r.company_id).filter(Boolean))] as number[];
        if (companyIds.length > 0) {
            const { data: companies } = await supabase
                .from('company_master')
                .select('company_id, company_master')
                .in('company_id', companyIds);
            const nameById = new Map((companies || []).map((c: any) => [c.company_id, c.company_master]));
            records.forEach((r: any) => { r.company_name = r.company_id ? (nameById.get(r.company_id) || null) : null; });
        }
    }

    return records;
}

export async function markAsResigned(id: string, resignData: {
    resign_date: string;
    resign_note: string;
    resignation_reason?: string
}) {
    const supabase = adminAuthClient;
    const { data: updated, error } = await (supabase
        .from('employment_record' as any) as any)
        .update({
            hiring_status: 'Resigned',
            resign_date: resignData.resign_date,
            resign_note: resignData.resign_note,
            // use resignation_reason column
            resignation_reason: resignData.resignation_reason
        })
        .eq('employment_record_id', id)
        .select('candidate_id')
        .single();

    if (error) {
        console.error('Error marking as resigned:', error);
        return { success: false, error: error.message };
    }

    // Profile side of the resignation: tag Ex-Central (and drop "Internal Candidate"), and close
    // the experience that was created for this placement (end date = resign date).
    // candidate_status is an array that may hold other tags, so the sync appends/removes only its own.
    const sync = await syncPlacementProfile(id, { mirror: false });
    if (!sync.success) console.error('Resignation profile sync failed:', sync.error);

    revalidatePath('/requisitions/placements');
    revalidatePath('/requisitions/resignations');
    revalidatePath('/internal');
    return { success: true };
}

export async function updateEmploymentRecord(id: string, data: any) {
    const supabase = adminAuthClient;

    // Calculate annual if base is changed
    const annual_salary = data.base_salary ? data.base_salary * 12 : undefined;
    const outsource_fee = annual_salary ? annual_salary * 0.20 : undefined;

    // Prepare update payload
    const updatePayload: any = {
        ...data
    };

    if (annual_salary !== undefined) {
        updatePayload.annual_salary = annual_salary;
        updatePayload.outsource_fee_20_percent = outsource_fee;
    }

    // Clean up undefined/nulls if needed, but Supabase handles partial updates well

    const { error } = await (supabase
        .from('employment_record' as any) as any)
        .update(updatePayload)
        .eq('employment_record_id', id);

    if (error) {
        console.error('Error updating employment record:', error);
        return { success: false, error: error.message };
    }

    // Start Date / company / resign date may have changed -> keep the candidate's linked experience
    // row (and tags) in step. Non-fatal: the placement edit itself already succeeded.
    const sync = await syncPlacementProfile(id);
    if (!sync.success) console.error('Placement profile sync failed:', sync.error);

    revalidatePath('/requisitions/placements');
    revalidatePath('/requisitions/resignations');
    return { success: true, profileSync: sync.success ? undefined : sync.error };
}

export async function getResignationReasons() {
    const supabase = adminAuthClient as any;
    const { data, error } = await supabase
        .from('resignation_reason_master')
        .select('reason')
        .order('reason', { ascending: true });

    if (error) {
        console.error('Error fetching resignation reasons:', error);
        return [];
    }

    return data.map((r: any) => r.reason);
}

export async function addResignationReason(reason: string) {
    const supabase = adminAuthClient as any;
    const { error } = await supabase
        .from('resignation_reason_master')
        .insert([{ reason }]);

    if (error) {
        console.error('Error adding resignation reason:', error);
        return { success: false, error: error.message };
    }

    return { success: true };
}

export async function updateCandidateDOB(candidateId: string, dob: string | null) {
    const supabase = adminAuthClient;
    const { error } = await (supabase
        .from('Candidate Profile') as any)
        .update({ date_of_birth: dob })
        .eq('candidate_id', candidateId);

    if (error) {
        console.error('Error updating candidate DOB:', error);
        return { success: false, error: error.message };
    }

    revalidatePath('/requisitions/placements');
    return { success: true };
}

export async function getEmploymentCounts() {
    const supabase = adminAuthClient;

    const { count: activeCount, error: activeError } = await supabase
        .from('employment_record')
        .select('*', { count: 'exact', head: true })
        .eq('hiring_status', 'Active');

    const { count: resignedCount, error: resignedError } = await supabase
        .from('employment_record')
        .select('*', { count: 'exact', head: true })
        .eq('hiring_status', 'Resigned');

    if (activeError || resignedError) {
        console.error('Error fetching employment counts:', activeError || resignedError);
        return { active: 0, resigned: 0 };
    }

    return {
        active: activeCount || 0,
        resigned: resignedCount || 0
    };
}
