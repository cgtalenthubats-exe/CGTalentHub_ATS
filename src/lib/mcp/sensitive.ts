// Salary / compensation data is NOT gated: the recruiters using the connector own that data (owner decision 2026-12-08).
// Only credentials and system tables are kept out of reach.

/** Credentials, not business data — never readable through the connector. */
const BLOCKED_SQL = /\bn8n_configs\b|\bauth\s*\.|\bvault\s*\.|\bstorage\s*\.\s*objects\b|\bmcp_audit_log\b/i;

export function isBlockedSql(sql: string) {
    return BLOCKED_SQL.test(sql);
}
