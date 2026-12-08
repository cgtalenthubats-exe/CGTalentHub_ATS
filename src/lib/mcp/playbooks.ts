// Step-by-step methods served by get_playbook. The Claude Skills in mcp-skills/ are thin wrappers that point here,
// so editing a playbook updates every user immediately (no skill re-upload).

const COMMON = `
Common rules: reply in the user's language · cite every web fact with source + date · never invent people, titles or
numbers · DB first, web second · candidate data is confidential · writes need preview + explicit yes.
`;

export const PLAYBOOKS: Record<string, { title: string; when: string; body: string }> = {
    "executive-sourcing": {
        title: "Executive sourcing for a role (DB + internet)",
        when: "User wants candidates for a role / JR, including people not yet in our database.",
        body: `
1. Pin down the brief: role, level, property type / star rating, brand or chain, location (work vs based-in), must-haves,
   exclusions (current client companies, Internal Candidate?), target number. If a JR exists, read it (get_jr) incl.
   job_description and budget. Ask at most one clarifying question; otherwise state your assumptions.
2. Internal pool first: search_candidates or run_sql. Note labels (Blacklist, Over-aged, Internal Candidate, Ex-Central)
   and whether they are already in this JR. Check recent activity (status_log, pre_screen_log) for context.
3. Internet sourcing: build a target list of companies/properties (competitor hotels, same-tier brands, the region),
   then search for the people in those roles: press releases / appointment news, hotel & company websites,
   industry media (e.g. Hospitality Net, TTG, HotelierAsia, Skift), conference speaker lists, public LinkedIn results.
   Capture name, current title, company, location, source URL + date, LinkedIn URL if public.
   Verify recency — executives move; prefer sources from the last 12 months and say when a fact is older.
4. De-duplicate: check_candidates_exist with everyone you found. Split into "already in DB (candidate_id)" and "new".
5. Present ONE longlist table: name · current role · company · location · why they fit · source · in DB? (+ labels).
   Rank by fit and explain briefly. Flag risks (blacklist, over-aged, internal, flight risk, recently moved).
6. Next actions (only after the user picks): import_linkedin_profiles for new people (confirm=false preview first — it
   costs Apify credits and runs async), then add_candidates_to_jr (after the import finishes, find their new
   candidate_ids in csv_upload_logs by batch_id). Offer refresh_candidates for stale DB profiles.
${COMMON}`,
    },
    "talent-mapping": {
        title: "Talent map of a market / role family",
        when: "User wants to see who holds a type of role across a market (e.g. all 5-star GMs in Phuket) and our coverage.",
        body: `
1. Define the universe: role(s), geography, property tier/brands, time frame (current only?).
2. Build the company/property list from the web (openings, brand portfolios, hotel lists) and from the DB
   (company_master by group/rating/chain, v_hotel_chain_master). Note properties opening in the next 12–24 months.
3. For each company/property find the incumbent (DB current experiences first, then web). Mark: in DB / not in DB /
   unknown, plus recent moves.
4. Coverage stats: how many of the market we already hold, gaps by brand/area/level. Let SQL do the counting.
5. Output: map table (company · property · role · incumbent · in DB? · source), coverage summary, list of gaps to
   source, people who moved recently (refresh candidates). Offer to export as a spreadsheet or slides with photos.
${COMMON}`,
    },
    "market-research": {
        title: "Market research for hospitality / retail executive hiring",
        when: "User asks about a market, competitor, company, hotel pipeline, trends or hiring demand.",
        body: `
1. Clarify the question and the decision it supports (client pitch, JR strategy, salary talk, target list).
2. Web research: hotel openings and pipeline (brand announcements, STR/CoStar summaries, news), M&A and brand
   conversions, leadership changes, expansions/closures, tourism and occupancy indicators, labour market and pay trends.
   Prefer primary sources (company releases, investor reports, government tourism data); date every number.
3. Connect to our data: how many candidates we hold from the companies/brands involved (run_sql), our placements and
   active JRs in that space (job_requisitions, employment_record), org charts we have.
4. Output: short executive summary, key facts with sources, implications for recruitment (demand for which roles,
   which companies to target, talent risks), and suggested next actions (talent map, sourcing list, refresh).
${COMMON}`,
    },
    "candidate-deep-dive": {
        title: "Deep dive on one candidate",
        when: "User asks for a full picture of a person (before a submission, interview or offer).",
        body: `
1. get_candidate_profile + run_sql for: all experiences, enhance text (headline, about, skills, education, languages),
   JR history with current statuses (latest status_log), interview_feedback, pre_screen_log, reference_checks,
   labels and compensation.
2. Career analysis: trajectory, tenure per role, brands/tiers, scope (property size, multi-property, region), gaps,
   moves between companies, international exposure.
3. Web check: current role still correct? recent news, awards, interviews, appointments. Flag mismatches with our DB
   (offer refresh_candidates or a preview_write fix).
4. Output: one-page profile (photo from "Candidate Profile".photo), strengths, concerns, questions to ask, fit vs the JR
   if one is given. Cite web sources.
${COMMON}`,
    },
    "org-intel": {
        title: "Organisation intelligence for a target company",
        when: "User wants the leadership / org structure of a company or hotel.",
        body: `
1. Our org charts: org_chart_uploads (by company_name / company_id, branch_name) + all_org_nodes (people, parent_node_id
   hierarchy, matched_candidate_id = already in our DB). Note modify_date — charts can be old.
2. Our candidates currently at that company (current experiences by company_id).
3. Web: leadership pages, appointment news, public LinkedIn results, to confirm or update names and titles.
4. Output: org tree (top 2–3 levels) with in-DB markers and photos where we have them, changes vs our chart, people to
   approach, and who is missing from our DB (offer import). Don't write to org chart tables unless the user asks.
${COMMON}`,
    },
    "comp-benchmark": {
        title: "Compensation benchmark",
        when: "User asks what a role pays / whether a budget or offer is competitive.",
        body: `
1. Clarify the role, level, property tier, location and whether a JR budget is involved.
2. Internal data: "Candidate Profile".gross_salary_base_b_mth (+ bonus_mth months, allowances) for candidates in the
   cohort (position_keyword / level, star rating, country/region, current role), employment_record.base_salary for what
   we actually placed at, and the JR budget_min/max if a JR is given. Report n, median, P25–P75; drop obvious outliers
   and say so. Small n (<5) → say it is indicative only.
3. Web: published salary guides (Hays, Michael Page, Robert Walters, HVS etc.) with year and currency.
4. Output: table internal vs market, the JR budget position, recommendation, caveats. Don't spread individual salaries
   with names unless the user asks.
${COMMON}`,
    },
    "jr-briefing": {
        title: "JR briefing / pipeline review",
        when: "User asks for the status of a JR or all their JRs, or what to do next.",
        body: `
1. Load the JR (get_jr or run_sql on job_requisitions) and current statuses (latest status_log per jr_candidate).
2. Funnel by stage (status_master order), time in current stage (status_log dates), Top Profile vs Longlist, interview
   feedback and head_recruit_feedback comments.
3. Highlight: stalled candidates (no change in 14+ days), stages with no one, offers pending, blacklisted/internal people
   in the list, missing feedback.
4. Suggest next actions (approach X, chase HM feedback, source more for stage gaps) and offer to do them
   (update_jr_status / add_candidates_to_jr with preview, or a sourcing run).
${COMMON}`,
    },
    "jr-intake": {
        title: "Open a new JR (with JD)",
        when: "User wants to open / create a JR, or needs a job description written.",
        body: `
1. Collect: position, BU (reuse an existing bu value), sub BU / property, New or Replacement (+ the JR it replaces),
   request date, budget (THB/month) if known, must-haves, reporting line, location. Ask only for what is missing.
2. Reference: run_sql for past JRs with a similar position_jr (job_description, budget, how they ended) and for our
   placements in similar roles; check the web for the property / brand context and current market expectations.
3. Draft the JD (summary, key responsibilities, requirements, nice-to-haves, what success looks like). Iterate with
   the user until they are happy. Write in the language they want (often English for JDs).
4. create_jr with confirm=false → show the preview → confirm=true after an explicit yes. Report the new jr_id.
5. Offer the next step: executive-sourcing for the new JR (DB + web), then add_candidates_to_jr for the picks.
${COMMON}`,
    },
    "data-hygiene": {
        title: "Data clean-up",
        when: "User asks to fix or tidy data, or you notice errors.",
        body: `
1. Find the issue with run_sql and size it (how many rows, examples).
2. Explain the cause and the proposed fix; include the rules from get_ats_guide('writing') and ('data_quality').
3. preview_write in small, reviewable batches (show before/after for a sample + totals). Bulk fixes: show the full count
   and a sample of at least 10 rows.
4. Commit only after explicit yes; report what changed. For stale LinkedIn data, offer refresh_candidates instead of
   hand edits.
${COMMON}`,
    },
};

export function playbookIndex() {
    return Object.entries(PLAYBOOKS).map(([name, p]) => ({ name, title: p.title, when: p.when }));
}
