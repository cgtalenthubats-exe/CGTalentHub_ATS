import { currentActor } from "./context";

/**
 * Deep links into the CG-ERS web app. Single source of truth for the URL patterns
 * (same ones the app itself uses — see candidate-list, requisitions/manage, org-chart-v2).
 * The origin comes from the request that reached /api/mcp, so previews and prod each link to themselves.
 */
const enc = encodeURIComponent;

export function appOrigin(): string {
    return currentActor().origin.replace(/\/$/, "");
}

export const links = {
    candidate: (candidateId: string) => `${appOrigin()}/candidates/${enc(candidateId)}`,
    jr: (jrId: string) => `${appOrigin()}/requisitions/manage?jr_id=${enc(jrId)}`,
    jrCandidate: (jrCandidateId: number | string, jrId?: string | null) =>
        `${appOrigin()}/requisitions/manage/candidate/${enc(String(jrCandidateId))}${jrId ? `?jr_id=${enc(jrId)}` : ""}`,
    orgChart: (uploadId: string) => `${appOrigin()}/org-chart-v2/${enc(uploadId)}`,
    orgChartList: () => `${appOrigin()}/org-chart-v2`,
};
