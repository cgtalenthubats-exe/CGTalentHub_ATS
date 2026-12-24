export interface JobRequisition {
    id: string; // jr_id
    job_title: string;
    hiring_manager_id: string;
    hiring_manager_name?: string; // Joined
    department: string;
    division: string; // Business Unit
    status: 'Open' | 'Closed' | 'On Hold' | 'Draft';
    headcount_total: number;
    headcount_hired: number;
    opened_date: string;
    target_date?: string;
    is_active: 'Active' | 'Inactive' | 'Closed' | null;
    location?: string;
    job_description?: string;
    created_at: string;
    updated_at: string;
    title: string; // Alias for job_title
    jr_type: string; // New or Replacement
    created_by?: string;
    original_jr_id?: string;
    feedback_file?: string;
    closed_date?: string | null; // Set automatically when is_active transitions to 'Closed'; freezes JR aging
    jr_note?: string | null;
    critical_focus?: 'Critical role' | null; // JR priority flag (NULL = normal)
    // Monthly basic-salary budget in THB (job_requisitions.budget_min/max/note). Also editable from the
    // Salary Benchmark tab; entered here at create/edit time so it's on the JR from the start.
    budget_min?: number | null;
    budget_max?: number | null;
    budget_note?: string | null;
}

export interface JRCandidate {
    id: string; // jr_candidate_id
    jr_id: string;
    candidate_id: string;
    status: string; // temp_status
    source: string; // list_type (Top Profile / Long List / Manual)
    list_type?: string;
    rank?: string;
    created_at: string;
    updated_at: string;

    // Joined Fields (for UI)
    candidate_name?: string;
    candidate_email?: string;
    candidate_mobile?: string;
    candidate_current_position?: string; // job_function
    candidate_current_company?: string;
    candidate_current_company_id?: string;
    candidate_current_company_industry?: string;
    candidate_current_company_group?: string;
    candidate_is_current_job?: string; // 'Current' | 'Latest Experience' | null
    candidate_primary_unset?: boolean; // has concurrent Current roles but no is_primary_current pick yet
    candidate_concurrent_count?: number; // other genuinely-Current experiences besides the primary pick
    candidate_country?: string; // country(note) formatted
    candidate_image_url?: string; // photo
    candidate_age?: number;
    candidate_gender?: string;
    candidate_linkedin_url?: string;
    candidate_checked?: string;
    candidate_status?: string[] | null;
    candidate_nationality?: string;
    candidate_region?: string;
    candidate_industry?: string;
    candidate_hotel_rating?: string;
    history_count?: number;
    candidate_reviewers?: string[];
    candidate_experiences?: JRCandidateExperience[];
    head_recruit_feedback?: string;
    head_recruit_note?: string;
}

export const HEAD_RECRUIT_FEEDBACK_OPTIONS = [
    "Can Approach",
    "Keep in Longlist",
    "Not fit - Remove",
    "Not fit - Too Junior",
    "Not fit - Too Senior",
    "Not fit - Compensation Gap",
    "Not fit",
    "Don't touch",
] as const;

export type HeadRecruitFeedback = typeof HEAD_RECRUIT_FEEDBACK_OPTIONS[number];

export interface JRCandidateExperience {
    id: number;
    company: string;
    position: string;
    start_date: string;
    end_date: string;
    country: string;
    company_industry?: string;
    is_current_job?: string;
    is_primary_current?: boolean | null;
}

export interface JRAnalytics {
    countsByStatus: { status: string; count: number }[];
    agingByStatus: {
        status: string;
        avgDays: number;
        minDays: number;
        maxDays: number;
        visits: number;
        closedCount: number;
        ongoingCount: number;
    }[];
}

export interface StatusLog {
    log_id: number;
    jr_candidate_id: string;
    status: string;
    timestamp: string;
    updated_by: string;
    note: string | null;
}

export interface InterviewFeedback {
    id: string; // feedback_id
    jr_candidate_id: string;
    interviewer_id: string;
    interviewer_name: string;
    round: string; // "1", "2", "Final"
    rating: number; // 1-5 or 1-10
    recommendation: 'Strong Hire' | 'Hire' | 'No Hire' | 'Strong No Hire';
    comments: string; // Rich Text (HTML)
    created_at: string;
    updated_at: string;
}

export interface DashboardStats {
    total_jrs: number;
    active_jrs: number;
    total_candidates: number;
    avg_aging_days: number;
    candidates_by_status: { status: string; count: number }[];
    aging_by_stage: { stage: string; days: number }[];
}
