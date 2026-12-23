-- Sign Date = the day the JR candidate's status became 'Successful Placement'.
-- Backfill employment_record.sign_date from status_log for rows where it is still NULL.
--   * join: employment_record(jr_id, candidate_id) -> jr_candidates -> status_log
--   * status_log.timestamp is free text: 'M/D/YYYY' (normal) or 'YYYY-MM-DD...' (seen once)
--   * if the status was set more than once, the LATEST date wins
--   * rows with no such log (old imports) stay NULL; the dashboard falls back to Start Date for them
-- Reversible: UPDATE employment_record SET sign_date = NULL;
WITH parsed AS (
    SELECT er.employment_record_id,
           CASE
               WHEN sl.timestamp ~ '^\d{1,2}/\d{1,2}/\d{4}$' THEN to_date(sl.timestamp, 'FMMM/FMDD/YYYY')
               WHEN sl.timestamp ~ '^\d{4}-\d{2}-\d{2}'      THEN left(sl.timestamp, 10)::date
           END AS signed_on
    FROM public.employment_record er
    JOIN public.jr_candidates jc ON jc.jr_id = er.jr_id AND jc.candidate_id = er.candidate_id
    JOIN public.status_log sl ON sl.jr_candidate_id = jc.jr_candidate_id AND sl.status = 'Successful Placement'
    WHERE er.sign_date IS NULL
),
latest AS (
    SELECT employment_record_id, max(signed_on) AS signed_on
    FROM parsed
    WHERE signed_on IS NOT NULL
    GROUP BY employment_record_id
)
UPDATE public.employment_record er
SET sign_date = latest.signed_on
FROM latest
WHERE er.employment_record_id = latest.employment_record_id
  AND er.sign_date IS NULL;
