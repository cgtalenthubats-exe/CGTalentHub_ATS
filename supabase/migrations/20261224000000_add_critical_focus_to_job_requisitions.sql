-- JR-level priority flag (like jr_candidates.list_type for candidates).
-- NULL = not flagged, 'Critical role' = critical JR. Shown/filtered on JR Table + Pending Tasks.
ALTER TABLE public.job_requisitions
    ADD COLUMN IF NOT EXISTS critical_focus text;

ALTER TABLE public.job_requisitions
    DROP CONSTRAINT IF EXISTS job_requisitions_critical_focus_check;
ALTER TABLE public.job_requisitions
    ADD CONSTRAINT job_requisitions_critical_focus_check
    CHECK (critical_focus IS NULL OR critical_focus = 'Critical role');

COMMENT ON COLUMN public.job_requisitions.critical_focus IS
    'JR priority flag: NULL = normal, ''Critical role'' = critical JR (sorted first on JR Table / Pending Tasks).';
