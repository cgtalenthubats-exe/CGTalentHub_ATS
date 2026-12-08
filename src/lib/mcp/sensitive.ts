// Compensation / salary data needs an explicit "user confirmed" flag before the connector returns it.
// Detection is by table/column name, in both the SQL text and the returned row keys (catches SELECT *).

const SENSITIVE_COLUMN = /(_b_mth|_b_annual|salary|bonus_mth|other_income|provident_fund|outsource_fee|insurance|others_benefit|benefit_provided|annual_leave_days|education_support|flight_hometown|compensation_experience_id)/i;
const SENSITIVE_SQL = new RegExp(`employment_record|${SENSITIVE_COLUMN.source}`, "i");

/** Credentials, not business data — never readable through the connector. */
const BLOCKED_SQL = /\bn8n_configs\b|\bauth\s*\.|\bvault\s*\.|\bstorage\s*\.\s*objects\b|\bmcp_audit_log\b/i;

export function isBlockedSql(sql: string) {
    return BLOCKED_SQL.test(sql);
}

export function sqlLooksSensitive(sql: string) {
    return SENSITIVE_SQL.test(sql);
}

export function rowsHaveSensitiveKeys(rows: unknown[]): string[] {
    const hits = new Set<string>();
    for (const r of rows.slice(0, 50)) {
        if (r && typeof r === "object") {
            for (const k of Object.keys(r)) if (SENSITIVE_COLUMN.test(k)) hits.add(k);
        }
    }
    return [...hits];
}

export function isSensitiveColumn(name: string) {
    return SENSITIVE_COLUMN.test(name);
}

export const SENSITIVE_WARNING =
    "SENSITIVE DATA — this request touches salary / compensation / benefit data (Candidate Profile compensation " +
    "columns, jr_candidates salary columns, or employment_record). Do NOT show anything yet. Tell the user in their " +
    "language that you are about to access confidential compensation data, and ask them to confirm. Only after they " +
    "explicitly agree, call this tool again with the same arguments plus acknowledge_sensitive=true. The access is logged.";
