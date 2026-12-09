-- Placement -> candidate profile loop.
-- When a placement is confirmed the candidate's experience + tags are updated automatically
-- (src/lib/placement-sync-core.ts). Two columns make that possible:
--
--   employment_record.company_id            company_master.company_id of the company the person joined
--   candidate_experiences.employment_record_id  the experience row that was created/adopted for a
--                                           placement, so editing the placement updates that row
--                                           instead of creating duplicates (one row per placement).
ALTER TABLE public.employment_record
    ADD COLUMN IF NOT EXISTS company_id bigint;

ALTER TABLE public.candidate_experiences
    ADD COLUMN IF NOT EXISTS employment_record_id text;

CREATE UNIQUE INDEX IF NOT EXISTS candidate_experiences_employment_record_uidx
    ON public.candidate_experiences (employment_record_id)
    WHERE employment_record_id IS NOT NULL;

-- One-time: pre-fill company_id on existing placements from BU / Sub BU.
-- (Matched by name against company_master; sub-BUs without their own company_master entry
--  fall back to the BU's parent company.)  Only touches rows where company_id is still NULL.
UPDATE public.employment_record
SET company_id = CASE
    WHEN bu = 'CHR' THEN 6987                    -- Centara Hotels and Resorts
    WHEN bu = 'CPN' THEN 210                     -- Central Pattana
    WHEN bu = 'CRV' THEN 10065                   -- Central Retail Vietnam
    WHEN bu = 'CG'  THEN 765                     -- Central Group
    WHEN bu = 'CRC' AND sub_bu = 'CFW' THEN 19055 -- GO WHOLESALE
    WHEN bu = 'CRC' AND sub_bu = 'CMG' THEN 929   -- Central Marketing Group
    WHEN bu = 'CRC' AND sub_bu = 'PWB' THEN 3261  -- Power Buy
    WHEN bu = 'CRC' THEN 146                     -- Central Retail Corporation
END
WHERE company_id IS NULL;
