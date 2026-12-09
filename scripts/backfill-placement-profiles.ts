// One-off: run the placement -> candidate profile loop for every existing employment_record
// (experience row + Internal Candidate / Ex-Central tags), as if each had been confirmed in the app.
//
//   npx tsx scripts/backfill-placement-profiles.ts            # DRY RUN: prints what would change, writes nothing
//   npx tsx scripts/backfill-placement-profiles.ts --apply    # actually writes
//
// Safe to re-run: placements already linked/adopted are only brought in step, never duplicated.
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { syncPlacementToProfile } from "../src/lib/placement-sync-core";

config({ path: ".env.local" });

async function main() {
    const apply = process.argv.includes("--apply");
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local");
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

    // Oldest start first: if one candidate has several placements, "close the previous job" must run in time order.
    const { data: records, error } = await client
        .from("employment_record")
        .select("employment_record_id, candidate_name, hire_date, hiring_status")
        .order("hire_date", { ascending: true, nullsFirst: true })
        .order("employment_record_id", { ascending: true });
    if (error) throw error;

    console.log(`${apply ? "APPLY" : "DRY RUN"} — ${records!.length} employment records\n`);
    let changed = 0, skipped = 0, failed = 0;
    for (const r of records!) {
        const res = await syncPlacementToProfile(client, r.employment_record_id, { dryRun: !apply, mirror: false });
        const head = `${r.employment_record_id} ${r.candidate_name ?? "?"} [${r.hiring_status}, start ${r.hire_date ?? "-"}]`;
        if (!res.success) { failed++; console.log(`✗ ${head}\n    ERROR: ${res.error}`); continue; }
        if (res.actions.length === 0) { skipped++; console.log(`· ${head}${res.skipped ? `\n    skipped: ${res.skipped}` : "\n    nothing to do"}`); continue; }
        changed++;
        console.log(`✓ ${head}`);
        res.actions.forEach(a => console.log(`    - ${a}`));
        if (res.skipped) console.log(`    skipped: ${res.skipped}`);
    }
    console.log(`\n${apply ? "Applied" : "Would change"}: ${changed} records · nothing/skipped: ${skipped} · errors: ${failed}`);
}

main().catch(e => { console.error(e); process.exit(1); });
