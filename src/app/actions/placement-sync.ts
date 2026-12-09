"use server";

import { revalidatePath } from "next/cache";
import { adminAuthClient } from "@/lib/supabase/admin";
import { syncPlacementToProfile as syncCore, type PlacementSyncResult } from "@/lib/placement-sync-core";

/**
 * Keep the candidate's experience + Internal/Ex-Central tags in step with an employment_record.
 * Never throws: a failure here must not undo the placement itself — callers show a warning.
 */
export async function syncPlacementProfile(employmentRecordId: string, opts: { mirror?: boolean } = {}): Promise<PlacementSyncResult> {
    const result = await syncCore(adminAuthClient as any, employmentRecordId, { mirror: opts.mirror });
    if (result.success && result.candidateId) {
        revalidatePath(`/candidates/${result.candidateId}`);
        revalidatePath("/internal");
    } else if (!result.success) {
        console.error("syncPlacementProfile failed:", employmentRecordId, result.error, result.actions);
    }
    return result;
}
