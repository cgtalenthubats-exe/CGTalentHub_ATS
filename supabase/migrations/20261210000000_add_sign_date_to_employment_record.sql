-- Successful Placement table: add Sign Date alongside the existing hire_date.
-- hire_date stays as the column name but is now labelled "Start Date" in the UI
-- (renaming the column would touch RPCs/views/exports; label-only change is safer).
--   sign_date  = date the candidate signed the offer/contract (entered by recruiter)
--   hire_date  = Start Date -> basis for billing (fee) and year/period filters
-- KPI date (when the recruiter pressed Successful Placement in the JR) is NOT stored here;
-- it already lives in status_log (status = 'Successful Placement').
ALTER TABLE public.employment_record
    ADD COLUMN IF NOT EXISTS sign_date date;
