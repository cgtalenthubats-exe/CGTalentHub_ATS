"use server";

import PptxGenJS from "pptxgenjs";
import fs from "fs";
import path from "path";
import sharp from "sharp";
import { adminAuthClient } from "@/lib/supabase/admin";
import {
    groupExperiencesByCandidate,
    pickPrimaryExperience,
    formatExperienceHistory,
    formatEducationHeadline,
    experienceHistoryRuns,
    type ExperienceRow,
} from "@/lib/candidate-experience-utils";
import { generateAndStoreJDPdf } from "@/lib/jd-pdf";
import { isTopProfileCandidate, bucketLongList } from "@/lib/jr-longlist";

// ── Palette (same as export-pptx.ts) ─────────────────────────────────────────
const C = {
    indigo:   "6366f1",
    indigo50: "eef2ff",
    slate900: "0f172a",
    slate700: "334155",
    slate600: "475569",
    slate500: "64748b",
    slate400: "94a3b8",
    slate300: "cbd5e1",
    slate200: "e2e8f0",
    slate100: "f1f5f9",
    white:    "ffffff",
    green:    "22c55e",
    green50:  "f0fdf4",
    amber:    "f59e0b",
    amber50:  "fffbeb",
    red:      "ef4444",
    red50:    "fef2f2",
};

// ── Constants ─────────────────────────────────────────────────────────────────
const SHORT_PROFILE_PAGE_SIZE = 6;
const LONGLIST_PAGE_SIZE = 15;
const CHARS_PER_INCH_7_5PT = 18; // was tuned for 7pt (20/inch); scaled down for the bumped 7.5pt info text

const FIXED_GROUP_ORDER = [
    "Retail / FMCG / F&B",
    "Technology / Digital / Telecom",
    "Hospitality & Real Estate",
    "Financial Services / Banking / Insurance",
    "Consulting Firm / Consulting Services",
    "Others",
] as const;

// Fixed per-group identity color for the Summary Mapping slide — same group
// always gets the same color across every report, so recruiters learn to
// recognize "Hospitality = amber" etc. rather than colors shifting per JR.
const GROUP_COLORS: Record<string, string> = {
    "Retail / FMCG / F&B": "4338ca",                        // indigo-700
    "Technology / Digital / Telecom": "047857",              // emerald-700
    "Hospitality & Real Estate": "b45309",                   // amber-700
    "Financial Services / Banking / Insurance": "6d28d9",    // violet-700
    "Consulting Firm / Consulting Services": "be123c",       // rose-700
    "Others": "334155",                                      // slate-700
};
function groupColor(g: string): string {
    return GROUP_COLORS[g] ?? C.slate900;
}
// Light tint of each group color for the column card background (same family
// as GROUP_COLORS — e.g. indigo-50 under an indigo-700 header/border).
const GROUP_TINTS: Record<string, string> = {
    "Retail / FMCG / F&B": "eef2ff",
    "Technology / Digital / Telecom": "ecfdf5",
    "Hospitality & Real Estate": "fffbeb",
    "Financial Services / Banking / Insurance": "f5f3ff",
    "Consulting Firm / Consulting Services": "fff1f2",
    "Others": "f8fafc",
};
function groupTint(g: string): string {
    return GROUP_TINTS[g] ?? C.slate100;
}

// ── Types ─────────────────────────────────────────────────────────────────────
type StatusColor = {
    bg_color: string | null;        // hex without #, e.g. "fef2f2"
    font_color: string | null;      // hex without #
    row_color_enabled: boolean;
    stage_order: number;
};
export type StatusColorMap = Map<string, StatusColor>;

type JRInfo = {
    position_jr: string | null;
    bu: string | null;
    sub_bu: string | null;
    jr_id: string;
    jr_type: string | null;
    job_description: string | null;
    feedback_file: string | null;
    generated_jd_file: string | null;
};

export type CandidateForReport = {
    candidate_id: string;
    name: string;
    photo_url: string | null;
    linkedin: string | null;
    age: number | null;
    age_source: string | null;
    gender: string | null;
    nationality: string | null;
    job_function: string | null;
    candidate_status: string[] | null;
    position: string | null;
    company: string | null;
    company_id: number | null;
    location: string | null;
    group: string | null;
    rating: string | null;
    education: string | null;
    experience_history: string[];
    rank: number;
    list_type: string | null;
    latest_status: string | null;
    // score field kept for compatibility with bucketLongList (unused in JR Report)
    score: number;
};

export type JRReportData = {
    jr: JRInfo;
    allCandidates: CandidateForReport[];
    topProfileCandidates: CandidateForReport[];
    internalCandidates: CandidateForReport[];
    totalCandidates: number;
    topProfileCount: number;
    totalCompanies: number;
    statusColors: StatusColorMap;
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function sanitizeHyperlinkUrl(url: string | null | undefined): string | null {
    if (!url) return null;
    try {
        const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
        return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    } catch {
        return null;
    }
}

async function fetchImageBase64(url: string | null): Promise<string | null> {
    if (!url) return null;
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        try {
            const resized = await sharp(buf).resize(500, 500, { fit: "cover" }).jpeg({ quality: 78 }).toBuffer();
            return `data:image/jpeg;base64,${resized.toString("base64")}`;
        } catch {
            return null;
        }
    } catch { return null; }
}

let _linkedinIconUri: string | null = null;
function getLinkedinIconUri(): string | null {
    if (_linkedinIconUri !== null) return _linkedinIconUri;
    try {
        _linkedinIconUri = `data:image/png;base64,${fs.readFileSync(
            path.join(process.cwd(), "public", "linkedin-logo.png")
        ).toString("base64")}`;
    } catch (e) {
        console.error("Failed to load LinkedIn icon for JR Report PPTX", e);
        _linkedinIconUri = "";
    }
    return _linkedinIconUri;
}

// Wordmark is black/gray — only legible on white slide backgrounds, so it's
// added to content slides (Brief, Summary Mapping, Short Profile, Long List)
// and skipped on the dark cover/section-cover slides where it would vanish.
let _centralGroupLogoUri: string | null = null;
function getCentralGroupLogoUri(): string | null {
    if (_centralGroupLogoUri !== null) return _centralGroupLogoUri;
    try {
        _centralGroupLogoUri = `data:image/png;base64,${fs.readFileSync(
            path.join(process.cwd(), "public", "central-group-logo.png")
        ).toString("base64")}`;
    } catch (e) {
        console.error("Failed to load Central Group logo for JR Report PPTX", e);
        _centralGroupLogoUri = "";
    }
    return _centralGroupLogoUri;
}

const CG_LOGO_ASPECT = 126 / 1200; // source PNG is 1200×126
const CG_LOGO_W = 3.5;
const CG_LOGO_H = CG_LOGO_W * CG_LOGO_ASPECT;
function addCentralGroupLogo(pptx: PptxGenJS, slide: PptxGenJS.Slide, opts?: { y?: number }) {
    const uri = getCentralGroupLogoUri();
    if (!uri) return;
    const w = CG_LOGO_W, h = CG_LOGO_H;
    slide.addImage({ data: uri, x: 13.333 - w - 0.25, y: opts?.y ?? 0.08, w, h });
}

// ── Cover slide ───────────────────────────────────────────────────────────────
function addCoverSlide(pptx: PptxGenJS, jrId: string, jrTitle: string, total: number, dateStr: string) {
    const slide = pptx.addSlide();
    slide.background = { color: C.slate900 };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.1, h: "100%", fill: { color: C.indigo } });

    slide.addText("CG TALENT HUB", {
        x: 0.35, y: 0.3, w: 5, h: 0.35, fontSize: 9, bold: true, color: C.indigo, charSpacing: 4,
    });
    slide.addText("JR Candidate Report", {
        x: 0.35, y: 0.75, w: 12.6, h: 0.45, fontSize: 14, italic: true, color: C.slate400,
    });
    slide.addText(jrTitle || jrId, {
        x: 0.35, y: 1.4, w: 12.6, h: 2.2, fontSize: 38, bold: true, color: C.white, wrap: true, valign: "top",
    });

    const chips = [
        { x: 0.35, w: 1.5,  text: jrId },
        { x: 2.0,  w: 2.1,  text: `${total} Candidates` },
        { x: 4.25, w: 2.2,  text: dateStr },
    ];
    for (const chip of chips) {
        slide.addShape(pptx.ShapeType.roundRect, { x: chip.x, y: 4.6, w: chip.w, h: 0.42, fill: { color: "1e293b" }, rectRadius: 0.06 });
        slide.addText(chip.text, { x: chip.x, y: 4.6, w: chip.w, h: 0.42, align: "center", valign: "middle", fontSize: 9, color: C.slate400 });
    }
}

// ── Section cover ─────────────────────────────────────────────────────────────
function addSectionCoverSlide(pptx: PptxGenJS, eyebrow: string, title: string, subtitle: string) {
    const slide = pptx.addSlide();
    slide.background = { color: C.slate900 };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.1, h: "100%", fill: { color: C.indigo } });

    slide.addText(eyebrow.toUpperCase(), {
        x: 0.9, y: 2.55, w: 11.5, h: 0.35, fontSize: 10, bold: true, color: C.indigo, charSpacing: 4,
    });
    slide.addText(title, {
        x: 0.9, y: 2.95, w: 11.5, h: 1.1, fontSize: 34, bold: true, color: C.white, wrap: true, valign: "top",
    });
    slide.addText(subtitle, {
        x: 0.9, y: 3.95, w: 11.5, h: 0.5, fontSize: 13, italic: true, color: C.slate400, wrap: true, valign: "top",
    });
}

// ── JD helpers ─────────────────────────────────────────────────────────────────
function trunc(s: string | null | undefined, max: number): string {
    if (!s) return "";
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/**
 * Every JR is guaranteed a JD document once this resolves: a real uploaded
 * file if one exists, the auto-generated PDF if requisitions.ts already made
 * one, or — for older JRs saved before that existed — a lazily generated one
 * created and persisted right here so future exports don't redo the work.
 */
async function resolveJDFileUrl(jr: JRInfo): Promise<{ url: string | null; isGenerated: boolean }> {
    const uploadedUrl = sanitizeHyperlinkUrl(jr.feedback_file);
    if (uploadedUrl) return { url: uploadedUrl, isGenerated: false };

    const existingGeneratedUrl = sanitizeHyperlinkUrl(jr.generated_jd_file);
    if (existingGeneratedUrl) return { url: existingGeneratedUrl, isGenerated: true };

    if (!jr.job_description) return { url: null, isGenerated: false };

    try {
        const url = await generateAndStoreJDPdf(
            { jrId: jr.jr_id, title: jr.position_jr, bu: jr.bu, subBu: jr.sub_bu, jrType: jr.jr_type },
            jr.job_description
        );
        await (adminAuthClient.from("job_requisitions") as any).update({ generated_jd_file: url }).eq("jr_id", jr.jr_id);
        return { url: sanitizeHyperlinkUrl(url), isGenerated: true };
    } catch (e) {
        console.error("Failed to lazily generate JD PDF for report:", e);
        return { url: null, isGenerated: false };
    }
}

// ── JR Brief slide ────────────────────────────────────────────────────────────
async function addBriefSlide(pptx: PptxGenJS, jr: JRInfo) {
    const slide = pptx.addSlide();
    slide.background = { color: C.white };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.08, h: "100%", fill: { color: C.indigo } });
    addCentralGroupLogo(pptx, slide);
    slide.addText("THE BRIEF", {
        x: 0.3, y: 0.18, w: 12.75, h: 0.36, fontSize: 10, bold: true, color: C.indigo, charSpacing: 2,
    });
    slide.addText(jr.position_jr || jr.jr_id, {
        x: 0.3, y: 0.65, w: 12.75, h: 0.8, fontSize: 26, bold: true, color: C.slate900, wrap: true, valign: "top",
    });

    const chips = [
        jr.bu      ? { label: "BU",      value: jr.bu }      : null,
        jr.sub_bu  ? { label: "SUB BU",  value: jr.sub_bu }  : null,
        jr.jr_type ? { label: "JR TYPE", value: jr.jr_type } : null,
        { label: "JR ID", value: jr.jr_id },
    ].filter((c): c is { label: string; value: string } => c !== null);

    let curY = 1.55;
    if (chips.length) {
        const CHIP_W = 4.1, CHIP_H = 0.65, GAP = 0.2;
        chips.forEach((c, i) => {
            const cx = 0.3 + (i % 3) * (CHIP_W + GAP);
            const cy = curY + Math.floor(i / 3) * (CHIP_H + 0.15);
            slide.addShape(pptx.ShapeType.roundRect, {
                x: cx, y: cy, w: CHIP_W, h: CHIP_H, fill: { color: C.slate100 }, line: { color: C.slate200, width: 0.5 }, rectRadius: 0.08,
            });
            slide.addText(c.label, { x: cx + 0.18, y: cy + 0.08, w: CHIP_W - 0.36, h: 0.2, fontSize: 7.5, bold: true, color: C.indigo, charSpacing: 1 });
            slide.addText(c.value, { x: cx + 0.18, y: cy + 0.3, w: CHIP_W - 0.36, h: 0.3, fontSize: 12, bold: true, color: C.slate900, wrap: true });
        });
        curY += (CHIP_H + 0.15) * Math.ceil(chips.length / 3) + 0.2;
    }

    // "feedback_file" is the JD source file uploaded on the JR form (labelled
    // "Job Description File" there) — a misleading column name from an older
    // feature, but it's where the real original file lives when one exists.
    // Falls back to an auto-generated PDF (from the JD text) when it doesn't —
    // see resolveJDFileUrl — so this link is present for every JR, not just
    // ones where someone happened to upload a file.
    const { url: jdFileUrl, isGenerated } = await resolveJDFileUrl(jr);

    if (jr.job_description || jdFileUrl) {
        slide.addShape(pptx.ShapeType.line, { x: 0.3, y: curY, w: 12.75, h: 0, line: { color: C.slate200, width: 0.75 } });
        curY += 0.2;
        slide.addText("JOB DESCRIPTION", {
            x: 0.3, y: curY, w: 8, h: 0.24, fontSize: 8, bold: true, color: C.slate500, charSpacing: 1.5,
        });
        // Link to the full document — the text preview below is capped at 1400
        // chars and most JDs run much longer, so this is the only way to see
        // the whole thing (a real upload, or the auto-generated PDF stand-in).
        if (jdFileUrl) {
            const linkW = 2.6, linkH = 0.28;
            const linkX = 0.3 + 12.75 - linkW, linkY = curY - 0.03;
            slide.addShape(pptx.ShapeType.roundRect, {
                x: linkX, y: linkY, w: linkW, h: linkH,
                fill: { color: C.indigo50 }, line: { color: C.indigo, width: 0.75 }, rectRadius: linkH / 2,
                hyperlink: { url: jdFileUrl },
            });
            slide.addText(isGenerated ? "View Full JD (PDF)  ↗" : "View Original JD File  ↗", {
                x: linkX, y: linkY, w: linkW, h: linkH, fontSize: 8, bold: true, color: C.indigo,
                align: "center", valign: "middle", hyperlink: { url: jdFileUrl },
            });
        }
        curY += 0.3;
        if (jr.job_description) {
            slide.addText(trunc(jr.job_description, 1400), {
                x: 0.3, y: curY, w: 12.75, h: 7.2 - curY, fontSize: 11, color: C.slate700, wrap: true, valign: "top", lineSpacingMultiple: 1.35,
            });
        }
    }
}

// ── Summary Mapping layout constants (shared by the main slide and any
// per-group continuation cards spawned when a group's content overflows) ────
const SM_LH_XS  = 0.112;   // 7pt line height
const SM_LH_SM  = 0.122;   // 7.5pt line height
const SM_LH_MD  = 0.132;   // 8pt line height
const SM_GAP_XS = 0.04;
const SM_GAP_SM = 0.07;
const SM_GAP_MD = 0.1;
const SM_CARD_BOTTOM_PAD = 0.08;
const SM_CHARS_PER_INCH_7PT = 20;

type SMGroupStats = {
    people: number;
    companies: Set<string>;
    locations: Map<string, Set<string>>;    // location → Set<company>
    nationalities: Map<string, number>;
};
type SMBlock = { h: number; draw: (slide: any, x: number, y: number) => void };

/**
 * Flattens one group's content (people/company count, every location's full
 * company list, nationality breakdown) into a sequence of fixed-height blocks
 * that paginateSMBlocks() can lay out across as many cards as needed — no
 * company or nationality is ever cut with a "+N more not shown" note anymore.
 */
function computeSMGroupBlocks(stats: SMGroupStats, topCompanyKeys: Set<string>, w: number): SMBlock[] {
    const blocks: SMBlock[] = [];

    blocks.push({
        h: SM_LH_SM + SM_GAP_MD,
        draw: (slide, x, y) => {
            slide.addText(`${stats.people} people · ${stats.companies.size} companies`, {
                x, y, w, h: SM_LH_SM, fontSize: 7.5, color: C.slate500,
            });
        },
    });

    // Locations with Top Profile companies come first
    const sortedLocs = Array.from(stats.locations.entries()).sort(([locA, coA], [locB, coB]) => {
        const hasTopA = Array.from(coA).some(c => topCompanyKeys.has(`${c}|${locA}`));
        const hasTopB = Array.from(coB).some(c => topCompanyKeys.has(`${c}|${locB}`));
        if (hasTopA && !hasTopB) return -1;
        if (!hasTopA && hasTopB) return 1;
        return locA.localeCompare(locB);
    });

    for (const [locName, companies] of sortedLocs) {
        blocks.push({
            h: SM_LH_SM + SM_GAP_XS,
            draw: (slide, x, y) => {
                slide.addText(`${locName}  (${companies.size})`, {
                    x, y, w, h: SM_LH_SM, fontSize: 7.5, bold: true, color: C.slate700,
                });
            },
        });

        // Companies: top first, then alpha
        const sortedCos = Array.from(companies).sort((a, b) => {
            const tA = topCompanyKeys.has(`${a}|${locName}`);
            const tB = topCompanyKeys.has(`${b}|${locName}`);
            if (tA && !tB) return -1;
            if (!tA && tB) return 1;
            return a.localeCompare(b);
        });

        // Full company names, wrapped to fit the column instead of "…" truncated
        // — column width varies with how many groups are active, so a fixed
        // char limit either cut names short in wide columns or overflowed in
        // narrow ones.
        sortedCos.forEach((co, i) => {
            const isTop = topCompanyKeys.has(`${co}|${locName}`);
            const label = `• ${co}${isTop ? " **" : ""}`;
            const availW = w - 0.06;
            const charsPerLine = Math.max(10, Math.floor(availW * SM_CHARS_PER_INCH_7PT));
            const lineCount = Math.max(1, Math.ceil(label.length / charsPerLine));
            const lineH = SM_LH_XS * lineCount;
            const isLast = i === sortedCos.length - 1;
            blocks.push({
                h: lineH + (isLast ? SM_GAP_SM : 0),
                draw: (slide, x, y) => {
                    slide.addText(label, {
                        x: x + 0.06, y, w: availW, h: lineH, fontSize: 7,
                        color: isTop ? C.indigo : C.slate600, bold: isTop, wrap: true, valign: "top",
                    });
                },
            });
        });
    }

    blocks.push({
        h: SM_LH_SM + SM_GAP_XS,
        draw: (slide, x, y) => {
            slide.addText("Nationality", { x, y, w, h: SM_LH_SM, fontSize: 7.5, bold: true, color: C.slate500 });
        },
    });
    const natSorted = Array.from(stats.nationalities.entries()).sort((a, b) => b[1] - a[1]);
    for (const [nat, count] of natSorted) {
        blocks.push({
            h: SM_LH_XS,
            draw: (slide, x, y) => {
                slide.addText(`• ${nat}  ${count} ppl`, {
                    x: x + 0.06, y, w: w - 0.06, h: SM_LH_XS, fontSize: 7, color: C.slate500,
                });
            },
        });
    }

    return blocks;
}

type SMSlot = { slide: any; x: number; y: number; w: number; bottom: number };

/**
 * Lays blocks out top-to-bottom in `firstSlots`, moving to the next slot when
 * one runs out of room, and calling makeContinuationSlots() for a fresh batch
 * of slots once all current ones are used up. Slots share the block widths
 * they were computed for (computeSMGroupBlocks() bakes `w` into each block's
 * draw call), so continuation slots must reuse the same width as the slots
 * blocks were built against.
 */
function paginateSMBlocks(
    blocks: SMBlock[],
    firstSlots: SMSlot[],
    makeContinuationSlots: (batchNum: number) => SMSlot[],
) {
    let slots = firstSlots;
    let slotIdx = 0;
    let page = slots[0];
    let curY = page.y;
    let batchNum = 0; // 0 = the main slide's own slot(s); 1, 2, ... = continuation batches
    for (const block of blocks) {
        while (curY + block.h > page.bottom) {
            slotIdx++;
            if (slotIdx >= slots.length) {
                batchNum++;
                slots = makeContinuationSlots(batchNum);
                slotIdx = 0;
            }
            page = slots[slotIdx];
            curY = page.y;
        }
        block.draw(page.slide, page.x, curY);
        curY += block.h;
    }
}

// Continuation slides pack 3 narrow cards side by side (same width as a main
// column) instead of one lonely card centered on an otherwise-empty slide —
// the earlier one-card-per-slide version wasted most of the slide's width
// whenever a group's overflow was short (e.g. just its Nationality list).
const SM_CONT_LANES = 3;

/** One continuation slide with SM_CONT_LANES cards side by side, all for the same overflowing group, numbered sequentially starting at `startPageNum`. */
function addSMContinuationSlots(
    pptx: PptxGenJS, groupName: string, startPageNum: number, colW: number, bodyX: number, bodyW: number,
): SMSlot[] {
    const slide = pptx.addSlide();
    slide.background = { color: C.white };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.08, h: "100%", fill: { color: C.indigo } });
    addCentralGroupLogo(pptx, slide);

    // Eyebrow marking this as overflow from the main Summary Mapping slide,
    // not new content — matches the "SUMMARY MAPPING" eyebrow style there.
    slide.addText("APPENDIX — SUMMARY MAPPING (OVERFLOW)", {
        x: bodyX, y: 0.16, w: bodyW, h: 0.22, fontSize: 8.5, bold: true, color: C.indigo, charSpacing: 2,
    });

    const gap = 0.14;
    const lanesW = SM_CONT_LANES * colW + (SM_CONT_LANES - 1) * gap;
    const x0 = bodyX + (bodyW - lanesW) / 2; // center the whole lane group on the slide
    const topY = 0.55, bottomY = 7.3;
    const headerH = 0.32;
    const padX = 0.08;

    const slots: SMSlot[] = [];
    for (let lane = 0; lane < SM_CONT_LANES; lane++) {
        const x = x0 + lane * (colW + gap);

        slide.addShape(pptx.ShapeType.roundRect, {
            x, y: topY, w: colW, h: bottomY - topY,
            fill: { color: groupTint(groupName) }, line: { color: groupColor(groupName), width: 1 },
            rectRadius: 0.05,
        });
        slide.addShape(pptx.ShapeType.roundRect, {
            x, y: topY, w: colW, h: headerH, fill: { color: groupColor(groupName) }, rectRadius: 0.05,
        });
        slide.addShape(pptx.ShapeType.rect, {
            x, y: topY + headerH / 2, w: colW, h: headerH / 2, fill: { color: groupColor(groupName) },
        });
        slide.addText(`${groupName}  (cont'd ${startPageNum + lane})`, {
            x: x + 0.07, y: topY, w: colW - 0.14, h: headerH, fontSize: 8, bold: true, color: C.white, valign: "middle",
        });

        slots.push({ slide, x: x + padX, y: topY + headerH + SM_GAP_SM, w: colW - padX * 2, bottom: bottomY - SM_CARD_BOTTOM_PAD });
    }
    return slots;
}

// ── Summary Mapping slide ─────────────────────────────────────────────────────
function addSummaryMappingSlide(
    pptx: PptxGenJS,
    opts: {
        jrPosition: string;
        allCandidates: CandidateForReport[];
        topProfileCount: number;
        jrId: string;
    },
) {
    const { jrPosition, allCandidates, topProfileCount, jrId } = opts;

    // Build group stats
    const topCandidateIds = new Set(
        allCandidates
            .filter(c => (c.list_type ?? "").toLowerCase().includes("top"))
            .map(c => c.candidate_id)
    );
    // "Company|Location" composite key for Top Profile companies
    const topCompanyKeys = new Set<string>();
    const globalCompanies = new Set<string>();

    type GroupStats = {
        people: number;
        companies: Set<string>;
        locations: Map<string, Set<string>>;    // location → Set<company>
        nationalities: Map<string, number>;
    };
    const groupStats = new Map<string, GroupStats>();
    for (const g of FIXED_GROUP_ORDER) {
        groupStats.set(g, { people: 0, companies: new Set(), locations: new Map(), nationalities: new Map() });
    }

    for (const c of allCandidates) {
        const company = c.company || "";
        const loc = c.location || "N/A";
        const isTop = topCandidateIds.has(c.candidate_id);
        if (company) globalCompanies.add(company);
        if (isTop && company) topCompanyKeys.add(`${company}|${loc}`);

        const g = FIXED_GROUP_ORDER.includes(c.group as any) ? c.group! : "Others";
        const stats = groupStats.get(g)!;
        stats.people++;
        if (company) {
            stats.companies.add(company);
            if (!stats.locations.has(loc)) stats.locations.set(loc, new Set());
            stats.locations.get(loc)!.add(company);
        }
        const nat = c.nationality || "N/A";
        stats.nationalities.set(nat, (stats.nationalities.get(nat) ?? 0) + 1);
    }

    const activeGroups = FIXED_GROUP_ORDER.filter(g => (groupStats.get(g)?.people ?? 0) > 0);
    const totalCandidates = allCandidates.length;
    const totalCompanies = globalCompanies.size;

    // ── Slide ────────────────────────────────────────────────────────────────
    const slide = pptx.addSlide();
    slide.background = { color: C.white };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.08, h: "100%", fill: { color: C.indigo } });
    addCentralGroupLogo(pptx, slide);

    // Eyebrow + title
    slide.addText("SUMMARY MAPPING", {
        x: 0.28, y: 0.12, w: 13, h: 0.22, fontSize: 8.5, bold: true, color: C.indigo, charSpacing: 2,
    });
    slide.addText(jrPosition, {
        x: 0.28, y: 0.35, w: 13, h: 0.5, fontSize: 18, bold: true, color: C.slate900, wrap: true, valign: "top",
    });

    // Top Profile legend — a visible chip in the top-right corner, read before
    // the "**" marks scattered through the columns below (was a faint caption
    // buried at the bottom of the slide, easy to miss).
    const legendW = 1.9, legendH = 0.3;
    const legendX = 0.28 + 12.9 - legendW, legendY = 0.5; // nudged down to clear the (bigger) Central Group logo above it
    slide.addShape(pptx.ShapeType.roundRect, {
        x: legendX, y: legendY, w: legendW, h: legendH,
        fill: { color: C.indigo50 }, line: { color: C.indigo, width: 0.75 }, rectRadius: legendH / 2,
    });
    slide.addText([
        { text: "** ", options: { bold: true, color: C.indigo } },
        { text: "= Top Profile", options: { color: C.indigo } },
    ], {
        x: legendX, y: legendY, w: legendW, h: legendH, fontSize: 8, align: "center", valign: "middle",
    });

    // ── Group columns layout (computed before the hub so the tree connectors
    // below can line up with each column's center) ─────────────────────────
    const COLS = activeGroups.length || 1;
    const BODY_X = 0.28;
    const BODY_W = 12.9;
    const COL_GAP = 0.14;
    const colW = (BODY_W - COL_GAP * (COLS - 1)) / COLS;
    const BODY_Y = 1.68;
    const BODY_BOTTOM = 7.3;   // leave room for legend
    const colCenters = activeGroups.map((_, idx) => BODY_X + idx * (colW + COL_GAP) + colW / 2);

    // ── Hub → tree connectors ────────────────────────────────────────────────
    // Replaces the old narrative sentence with a single "hub" stat box (mirrors
    // an org-chart root node) with right-angle connector lines fanning out to
    // each group column in solid black — the group colors live on the header
    // bar and card border below, not on the connector itself.
    //
    // pptxgenjs has no native elbow-connector shape (PowerPoint's bentConnector3
    // needs raw OOXML injection — see injectConnectors() in org-chart-pptx/shared.ts,
    // which glues connectors to real org-chart node shapes via cNvPr ids; that
    // machinery is specific to that pipeline). Three plain line segments meeting
    // at right angles read the same way visually, so that's what's drawn here —
    // just with enough vertical room between hub/spine/columns for the joints
    // to actually be visible instead of collapsing into a single cramped tick.
    const HUB_Y = 0.88, HUB_H = 0.38, HUB_W = 5.8;
    const HUB_X = BODY_X + (BODY_W - HUB_W) / 2;
    const hubCenterX = HUB_X + HUB_W / 2;
    const SPINE_Y = HUB_Y + HUB_H + 0.2;

    slide.addShape(pptx.ShapeType.roundRect, {
        x: HUB_X, y: HUB_Y, w: HUB_W, h: HUB_H, fill: { color: C.slate900 }, rectRadius: 0.06,
    });
    slide.addText([
        { text: "Top ", options: { color: "cbd5e1" } },
        { text: `${topProfileCount}`, options: { bold: true, color: "a5b4fc" } },
        { text: " profiles out of ", options: { color: "cbd5e1" } },
        { text: `${totalCandidates}`, options: { bold: true, color: C.white } },
        { text: " candidates across ", options: { color: "cbd5e1" } },
        { text: `${totalCompanies}`, options: { bold: true, color: C.white } },
        { text: " companies", options: { color: "cbd5e1" } },
    ], {
        x: HUB_X, y: HUB_Y, w: HUB_W, h: HUB_H, fontSize: 13, align: "center", valign: "middle",
    });

    // All connector segments: solid black, 2¼pt — matches standard PowerPoint
    // connector styling rather than the group colors (those already carry the
    // color coding via the header/card below each stub).
    const CONNECTOR_LINE = { color: "000000", width: 2.25 };

    // Stem from the hub down to the horizontal spine
    slide.addShape(pptx.ShapeType.line, {
        x: hubCenterX, y: HUB_Y + HUB_H, w: 0, h: SPINE_Y - (HUB_Y + HUB_H), line: CONNECTOR_LINE,
    });
    // Horizontal spine connecting every active column (skipped when there's
    // only one — the stem + single stub already forms a straight line)
    if (colCenters.length > 1) {
        slide.addShape(pptx.ShapeType.line, {
            x: colCenters[0], y: SPINE_Y, w: colCenters[colCenters.length - 1] - colCenters[0], h: 0,
            line: CONNECTOR_LINE,
        });
    }
    // Stub dropping from the spine into each column
    activeGroups.forEach((_, idx) => {
        slide.addShape(pptx.ShapeType.line, {
            x: colCenters[idx], y: SPINE_Y, w: 0, h: BODY_Y - SPINE_Y,
            line: CONNECTOR_LINE,
        });
    });

    // Horizontal inset for body content so text doesn't run up against the
    // card border — the header stays flush (full colW) so it reads as the
    // card's own title strip, same as the reference mockup.
    const PAD_X = 0.08;
    const CONTENT_BOTTOM = BODY_BOTTOM - SM_CARD_BOTTOM_PAD;

    activeGroups.forEach((groupName, idx) => {
        const x = BODY_X + idx * (colW + COL_GAP);
        const stats = groupStats.get(groupName)!;
        const cx = x + PAD_X;
        const cw = colW - PAD_X * 2;

        // Card — background tint + border in the group's identity color,
        // turning what used to be a bare header strip over plain white into
        // one visually distinct box per group (matches the reference mockup).
        slide.addShape(pptx.ShapeType.roundRect, {
            x, y: BODY_Y, w: colW, h: BODY_BOTTOM - BODY_Y,
            fill: { color: groupTint(groupName) }, line: { color: groupColor(groupName), width: 1 },
            rectRadius: 0.05,
        });

        // Group name — solid header bar in that group's fixed identity color
        // (matching the connector stub above it and the card border) so the
        // color language stays consistent from the hub all the way down, and
        // never gets confused with the indigo used to highlight Top Profile
        // companies below.
        const nameLines = Math.max(1, Math.ceil(groupName.length / Math.floor(colW * 12)));
        const headerPad = 0.05;
        const headerH = SM_LH_MD * nameLines + headerPad * 2;
        slide.addShape(pptx.ShapeType.roundRect, {
            x, y: BODY_Y, w: colW, h: headerH, fill: { color: groupColor(groupName) }, rectRadius: 0.05,
        });
        // Square off the header's bottom corners (roundRect rounds all 4)
        // so it reads as a flat-bottomed title strip sitting atop the card.
        slide.addShape(pptx.ShapeType.rect, {
            x, y: BODY_Y + headerH / 2, w: colW, h: headerH / 2, fill: { color: groupColor(groupName) },
        });
        slide.addText(groupName, {
            x: x + 0.07, y: BODY_Y, w: colW - 0.14, h: headerH,
            fontSize: 8, bold: true, color: C.white, wrap: true, valign: "middle",
        });

        // Every location's full company list, and the full nationality
        // breakdown — nothing dropped. Whatever doesn't fit this card spills
        // onto continuation slides (same card style, "(cont'd N)", 3 packed
        // side by side per slide) instead of being cut off with a "+N more
        // not shown" note.
        const blocks = computeSMGroupBlocks(stats, topCompanyKeys, cw);
        paginateSMBlocks(
            blocks,
            [{ slide, x: cx, y: BODY_Y + headerH + SM_GAP_SM, w: cw, bottom: CONTENT_BOTTOM }],
            (batchNum) => addSMContinuationSlots(pptx, groupName, 2 + (batchNum - 1) * SM_CONT_LANES, colW, BODY_X, BODY_W),
        );
    });

    // Footer tag (Top Profile legend now lives as a chip up near the title)
    slide.addText(`${jrId}`, {
        x: 10.5, y: 7.33, w: 2.73, h: 0.15, fontSize: 7, color: C.slate400, align: "right",
    });
}

// ── Short Profile card slides ─────────────────────────────────────────────────
async function addShortProfileCardsSlides(
    pptx: PptxGenJS,
    candidates: CandidateForReport[],
    titleBase: string,
    statusColors: StatusColorMap,
) {
    const totalPages = Math.max(1, Math.ceil(candidates.length / SHORT_PROFILE_PAGE_SIZE));
    const photos = await Promise.all(candidates.map(c => fetchImageBase64(c.photo_url)));

    for (let page = 0; page < totalPages; page++) {
        const pageItems = candidates.slice(page * SHORT_PROFILE_PAGE_SIZE, (page + 1) * SHORT_PROFILE_PAGE_SIZE);
        const photoOffset = page * SHORT_PROFILE_PAGE_SIZE;

        const slide = pptx.addSlide();
        slide.background = { color: C.white };
        addCentralGroupLogo(pptx, slide);
        const title = totalPages > 1 ? `${titleBase} (${page + 1}/${totalPages})` : titleBase;
        slide.addText(title, { x: 0.3, y: 0.18, w: 12.75, h: 0.45, fontSize: 20, bold: true, color: C.slate900 });

        const GRID_X = 0.3, GRID_Y = 0.78, GAP = 0.2;
        const CARD_W = (12.7 - 2 * GAP) / 3;
        const CARD_H = (6.5 - GAP) / 2;

        pageItems.forEach((c, i) => {
            const col = i % 3, row = Math.floor(i / 3);
            const cx = GRID_X + col * (CARD_W + GAP), cy = GRID_Y + row * (CARD_H + GAP);
            const photo = photos[photoOffset + i];
            const displayRank = page * SHORT_PROFILE_PAGE_SIZE + i + 1;

            slide.addShape(pptx.ShapeType.roundRect, {
                x: cx, y: cy, w: CARD_W, h: CARD_H,
                fill: { color: C.slate100 }, line: { color: C.slate200, width: 0.5 }, rectRadius: 0.08,
            });

            // Header: rank + name — sized against the narrower status chip
            // below so long names (e.g. "Suwat Pakdeepattanapanich") get more
            // room before wrapping, instead of colliding with the chip.
            slide.addText(`${displayRank}. ${c.name}`, {
                x: cx + 0.15, y: cy + 0.08, w: CARD_W - 1.65, h: 0.4,
                fontSize: 13, bold: true, color: C.slate900, wrap: true, valign: "top",
            });

            // Status badge (top-right) — filled pill matching the status chip
            // style on JR Manage's candidate list (bg_color fill, font_color text)
            if (c.latest_status) {
                const sc = statusColors.get(c.latest_status);
                const chipBg = sc?.bg_color ? sc.bg_color.replace("#", "") : "e2e8f0";
                const chipText = sc?.font_color ? sc.font_color.replace("#", "") : C.slate600;
                const chipW = 1.3, chipH = 0.28;
                const chipX = cx + CARD_W - chipW - 0.15, chipY = cy + 0.12;
                slide.addShape(pptx.ShapeType.roundRect, {
                    x: chipX, y: chipY, w: chipW, h: chipH,
                    fill: { color: chipBg }, rectRadius: chipH / 2,
                });
                slide.addText(c.latest_status, {
                    x: chipX, y: chipY, w: chipW, h: chipH,
                    fontSize: 8, bold: true, color: chipText,
                    align: "center", valign: "middle",
                });
            }

            const photoX = cx + 0.15, photoY = cy + 0.5, photoS = 0.85;
            // Profile tags (e.g. "Internal Candidate") — from Candidate
            // Profile.candidate_status directly, distinct from the pipeline
            // status chip above (status_log). Mirrors the old n8n deck's
            // Top_Status field, which showed this separately from
            // Top_Latest_status on the same card. Rendered on the LinkedIn/
            // rating row below the photo (not its own reserved row — that
            // pushed every card's photo down, tagged or not) and sized to
            // its text instead of a fixed width. "Too Senior" is skipped
            // since it already surfaces as the pipeline chip when no real
            // status_log entry exists (see latest_status fallback in
            // fetchJRReportData).
            const profileTags = (c.candidate_status ?? []).filter(t => t !== "Too Senior");
            const profileTagLabel = profileTags.join(", ");

            // Photo
            if (photo) {
                slide.addImage({ data: photo, x: photoX, y: photoY, w: photoS, h: photoS, rounding: true });
            } else {
                slide.addShape(pptx.ShapeType.roundRect, {
                    x: photoX, y: photoY, w: photoS, h: photoS, fill: { color: "dde1f0" }, rectRadius: photoS / 2,
                });
                slide.addText(c.name.charAt(0).toUpperCase(), {
                    x: photoX, y: photoY, w: photoS, h: photoS,
                    align: "center", valign: "middle", fontSize: 22, bold: true, color: C.indigo,
                });
            }

            // Info lines
            const infoW = CARD_W - photoS - 0.45;
            const fields: { label: string; value: string }[] = [
                { label: "Position",    value: c.position    || "-" },
                { label: "Company",     value: c.company     || "-" },
                { label: "Nationality", value: c.nationality || "-" },
                { label: "Location",    value: c.location    || "-" },
                { label: "Age",         value: c.age != null ? `${c.age}` : "-" },
                { label: "Education",   value: c.education   || "-" },
            ];
            const charsPerLine = Math.max(10, Math.floor(infoW * CHARS_PER_INCH_7_5PT));
            let estLines = 0;
            const infoRuns: { text: string; options: any }[] = [];
            fields.forEach(f => {
                infoRuns.push({ text: `${f.label}: `, options: { bold: true } });
                infoRuns.push({ text: f.value, options: { breakLine: true } });
                estLines += Math.max(1, Math.ceil((f.label.length + 2 + f.value.length) / charsPerLine));
            });
            const infoH = estLines * 0.14;
            slide.addText(infoRuns, {
                x: photoX + photoS + 0.15, y: photoY, w: infoW, h: Math.max(photoS, infoH),
                fontSize: 7.5, color: C.slate600, wrap: true, valign: "top", lineSpacingMultiple: 1.15,
            });

            // LinkedIn + Rating row — pinned to a fixed offset below the photo
            // (not below wherever the info text happens to end) so Experience
            // always starts in the same place on every card; a long Education/
            // Position value just overflows past this row instead of pushing
            // it down the card.
            const badgeY = photoY + photoS + 0.1;
            let badgeCursorX = cx + 0.15;
            const linkedinIconUri = c.linkedin ? getLinkedinIconUri() : null;
            if (c.linkedin && linkedinIconUri) {
                slide.addImage({
                    data: linkedinIconUri,
                    x: badgeCursorX, y: badgeY, w: 0.26, h: 0.26,
                    hyperlink: { url: sanitizeHyperlinkUrl(c.linkedin)! },
                });
                badgeCursorX += 0.26 + 0.07;
            }
            if (c.rating) {
                slide.addShape(pptx.ShapeType.roundRect, {
                    x: badgeCursorX, y: badgeY, w: 0.95, h: 0.26, fill: { color: C.amber50 }, rectRadius: 0.05,
                });
                slide.addText(`★ ${c.rating}`, {
                    x: badgeCursorX, y: badgeY, w: 0.95, h: 0.26,
                    align: "center", valign: "middle", fontSize: 7.5, bold: true, color: C.amber,
                });
                badgeCursorX += 0.95 + 0.07;
            }
            if (profileTagLabel) {
                const tagH = 0.26, tagW = 0.16 + profileTagLabel.length * 0.058;
                slide.addShape(pptx.ShapeType.roundRect, {
                    x: badgeCursorX, y: badgeY, w: tagW, h: tagH,
                    fill: { color: "fef9c3" }, line: { color: "eab308", width: 0.5 }, rectRadius: tagH / 2,
                });
                slide.addText(profileTagLabel, {
                    x: badgeCursorX + 0.06, y: badgeY, w: tagW - 0.12, h: tagH,
                    fontSize: 6.5, bold: true, color: "854d0e", align: "center", valign: "middle", wrap: false,
                });
            }

            // Experience history
            if (c.experience_history.length) {
                const expY = badgeY + 0.34;
                slide.addText("EXPERIENCE", {
                    x: cx + 0.15, y: expY, w: CARD_W - 0.3, h: 0.18,
                    fontSize: 7, bold: true, color: C.slate500, charSpacing: 0.5,
                });
                slide.addText(experienceHistoryRuns(c.experience_history.slice(0, 5)), {
                    x: cx + 0.15, y: expY + 0.2, w: CARD_W - 0.3,
                    h: Math.max(0.3, cy + CARD_H - 0.1 - (expY + 0.24)),
                    fontSize: 7, color: C.slate600, wrap: true, valign: "top", lineSpacingMultiple: 1.15,
                });
            }
        });
    }
}

// ── Long List helpers ─────────────────────────────────────────────────────────
// isTopProfileCandidate / bucketLongList live in @/lib/jr-longlist (a "use
// server" file can only export async functions) — shared with the Excel
// export so row order never drifts between the two formats.
// Forced gray in the Long List table regardless of status_master's configured
// bg_color (which currently colors these the same red as Rejected) — matches
// the reference n8n/Central Group template and export-pptx.ts's GRAY_STATUSES.
const LONGLIST_GRAY_STATUSES = ["Not Open", "Not fit", "Too Senior"];

function addLongListSlide(pptx: PptxGenJS, results: CandidateForReport[], titleBase: string, statusColors: StatusColorMap) {
    const totalPages = Math.max(1, Math.ceil(results.length / LONGLIST_PAGE_SIZE));

    for (let page = 0; page < totalPages; page++) {
        const pageResults = results.slice(page * LONGLIST_PAGE_SIZE, (page + 1) * LONGLIST_PAGE_SIZE);
        const rowOffset = page * LONGLIST_PAGE_SIZE;

        const slide = pptx.addSlide();
        slide.background = { color: C.white };
        slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.08, h: "100%", fill: { color: C.indigo } });
        const title = totalPages > 1 ? `${titleBase} (${page + 1}/${totalPages})` : titleBase;
        slide.addText(title, { x: 0.3, y: 0.18, w: 6.5, h: 0.55, fontSize: 20, bold: true, color: C.slate900 });

        // Legend — matches the reference Central Group template's wording,
        // plus a third swatch for the Top Profile green highlight that
        // template didn't call out but does apply (see isTop below).
        addCentralGroupLogo(pptx, slide);
        // Solid swatch colors (not the pale row-tint versions) so the legend
        // itself reads clearly at a glance — gray reads as gray, red as red.
        slide.addShape(pptx.ShapeType.rect, { x: 8.7, y: 0.5, w: 0.22, h: 0.14, fill: { color: C.green } });
        slide.addText("= Top Profile", { x: 8.98, y: 0.47, w: 4.1, h: 0.2, fontSize: 8, color: C.slate600, valign: "middle" });
        slide.addShape(pptx.ShapeType.rect, { x: 8.7, y: 0.68, w: 0.22, h: 0.14, fill: { color: C.slate400 } });
        slide.addText("= Not Fit, Not open, Too senior", { x: 8.98, y: 0.65, w: 4.1, h: 0.2, fontSize: 8, color: C.slate600, valign: "middle" });
        slide.addShape(pptx.ShapeType.rect, { x: 8.7, y: 0.86, w: 0.22, h: 0.14, fill: { color: C.red } });
        slide.addText("= Rejected", { x: 8.98, y: 0.83, w: 4.1, h: 0.2, fontSize: 8, color: C.slate600, valign: "middle" });

        const hOpts = { bold: true, color: C.white, fill: { color: C.indigo }, valign: "middle" as const };
        const headerRow = [
            { text: "No",          options: { ...hOpts, align: "center" as const } },
            { text: "Company",     options: hOpts },
            { text: "Name",        options: hOpts },
            { text: "Position",    options: hOpts },
            { text: "Age",         options: { ...hOpts, align: "center" as const } },
            { text: "Gender",      options: { ...hOpts, align: "center" as const } },
            { text: "Location",    options: hOpts },
            { text: "Nationality", options: hOpts },
            { text: "LinkedIn",    options: { ...hOpts, align: "center" as const } },
            { text: "Remark",      options: hOpts },
        ];

        const dataRows = pageResults.map((r, idx) => {
            const isTop = isTopProfileCandidate(r);
            const isGray = LONGLIST_GRAY_STATUSES.includes(r.latest_status ?? "");
            const isRejected = r.latest_status === "Rejected (by candidate)";
            const sc = statusColors.get(r.latest_status ?? "");
            // status_master currently colors Not fit/Not Open the same red as
            // Rejected (row_color_enabled), which would make the "gray"
            // legend swatch a lie — Not Open/Not fit/Too Senior are forced
            // gray here (matching the reference Central Group template and
            // AI Assessment's export), same precedence as the old n8n logic:
            // Top Profile green wins over everything, then gray, then red,
            // then whatever else status_master has configured (e.g. Hold,
            // Successful Placement).
            const isColored = !isTop && !isGray && !isRejected && (sc?.row_color_enabled ?? false);
            const bgHex = isTop ? "dcfce7"
                : isGray ? C.slate200
                : isRejected ? C.red50
                : isColored && sc?.bg_color ? sc.bg_color.replace("#", "")
                : idx % 2 === 0 ? C.white : C.slate100;
            const fgHex = isTop ? "15803d"
                : isGray ? C.slate600
                : isRejected ? C.red
                : isColored && sc?.font_color ? sc.font_color.replace("#", "")
                : C.slate600;
            const highlighted = isTop || isGray || isRejected || isColored;
            const rowFill = { color: bgHex };
            const base = { fill: rowFill, valign: "middle" as const };
            return [
                { text: `${rowOffset + idx + 1}`,          options: { ...base, align: "center" as const, bold: true, color: highlighted ? fgHex : C.slate500 } },
                { text: r.company || "-",                   options: { ...base, color: fgHex } },
                { text: r.name,                             options: { ...base, bold: true, color: highlighted ? fgHex : C.slate900 } },
                { text: r.position || "-",                  options: { ...base, color: fgHex } },
                { text: r.age != null ? `${r.age}` : "-",  options: { ...base, align: "center" as const, color: fgHex } },
                { text: r.gender || "-",                    options: { ...base, align: "center" as const, color: fgHex } },
                { text: r.location || "-",                  options: { ...base, color: fgHex } },
                { text: r.nationality || "-",                options: { ...base, color: fgHex } },
                { text: r.linkedin ? "View" : "-",          options: (() => { const u = sanitizeHyperlinkUrl(r.linkedin); return u ? { ...base, align: "center" as const, color: C.indigo, hyperlink: { url: u } } : { ...base, align: "center" as const, color: C.slate300 }; })() },
                { text: r.latest_status ?? "-",             options: { ...base, color: fgHex, bold: highlighted } },
            ];
        });

        (slide as any).addTable([headerRow, ...dataRows], {
            x: 0.2, y: 1.1, w: 12.9,
            fontSize: 8,
            rowH: 0.3,
            border: { type: "solid", pt: 0.5, color: C.slate200 },
            colW: [0.45, 1.9, 1.8, 2.2, 0.5, 0.65, 1.15, 1.15, 0.7, 1.6],
        });
    }
}

// ── Data fetching ─────────────────────────────────────────────────────────────
export async function fetchJRReportData(jrId: string): Promise<JRReportData> {
    const [jrRes, jrCandidatesRes] = await Promise.all([
        adminAuthClient
            .from("job_requisitions")
            .select("position_jr, bu, sub_bu, jr_id, jr_type, job_description, feedback_file, generated_jd_file")
            .eq("jr_id", jrId)
            .single(),
        adminAuthClient
            .from("jr_candidates")
            .select("candidate_id, jr_candidate_id, rank, list_type")
            .eq("jr_id", jrId),
    ]);

    const jr = (jrRes.data ?? { position_jr: null, bu: null, sub_bu: null, jr_id: jrId, jr_type: null, job_description: null, feedback_file: null, generated_jd_file: null }) as JRInfo;
    const jrCandidates = (jrCandidatesRes.data ?? []) as any[];

    // Always fetch status_master for coloring (needed even for empty JR)
    const statusMasterRes = await adminAuthClient
        .from("status_master")
        .select("status, stage_order, font_color, bg_color, row_color_enabled");
    const statusColors: StatusColorMap = new Map(
        (statusMasterRes.data ?? []).map((s: any) => [
            s.status as string,
            {
                bg_color:          s.bg_color   ? String(s.bg_color).replace("#", "")   : null,
                font_color:        s.font_color ? String(s.font_color).replace("#", "") : null,
                row_color_enabled: Boolean(s.row_color_enabled),
                stage_order:       Number(s.stage_order ?? 99),
            } satisfies StatusColor,
        ])
    );
    // "Too Senior" lives in Candidate Profile.candidate_status (profile-level tag),
    // not in status_master. Add it manually so bucket sorting + row coloring work.
    statusColors.set("Too Senior", {
        bg_color:          "f1f5f9",  // slate100 — visually distinct from the red cluster
        font_color:        "64748b",  // slate500
        row_color_enabled: true,
        stage_order:       95,
    });

    if (!jrCandidates.length) {
        return { jr, allCandidates: [], topProfileCandidates: [], internalCandidates: [], totalCandidates: 0, topProfileCount: 0, totalCompanies: 0, statusColors };
    }

    const candidateIds = jrCandidates.map((j: any) => j.candidate_id as string);
    const jrCandidateIds = jrCandidates.map((j: any) => j.jr_candidate_id as string);

    // Supabase/PostgREST caps any single select at 1000 rows with no error — it just
    // truncates. A JR with enough experience-heavy candidates (GM/CEO level, several roles
    // each) can blow past 1000 candidate_experiences rows on its own; a single .in() query
    // here would silently drop some candidates' experiences from the report. .order('id') is
    // required, not optional: .range() is LIMIT/OFFSET, and without a stable sort Postgres
    // doesn't guarantee the same row order across the separate round trips each page is —
    // a row can land outside every page's window and never get fetched at all. (Same bug
    // found and fixed in getJRCandidates/jr-candidates.ts — see that file's fetchAllRows.)
    const SUPABASE_PAGE_SIZE = 1000;
    async function fetchAllRows(table: string, select: string, column: string, ids: string[]): Promise<any[]> {
        if (ids.length === 0) return [];
        const rows: any[] = [];
        let offset = 0;
        while (true) {
            const { data, error } = await (adminAuthClient as any)
                .from(table)
                .select(select)
                .in(column, ids)
                .order("id", { ascending: true })
                .range(offset, offset + SUPABASE_PAGE_SIZE - 1);
            if (error) {
                console.error(`Error fetching ${table} at offset ${offset}:`, error);
                break;
            }
            if (!data || data.length === 0) break;
            rows.push(...data);
            if (data.length < SUPABASE_PAGE_SIZE) break;
            offset += SUPABASE_PAGE_SIZE;
        }
        return rows;
    }

    // Parallel data fetch
    const [profilesRes, expData, enhanceRes, statusRes] = await Promise.all([
        adminAuthClient
            .from("Candidate Profile")
            .select("candidate_id, name, photo, linkedin, age, age_source, nationality, gender, candidate_status, job_function")
            .in("candidate_id", candidateIds),
        fetchAllRows(
            "candidate_experiences",
            "id, candidate_id, position, company, company_id, country, start_date, end_date, is_current_job, is_primary_current",
            "candidate_id",
            candidateIds
        ),
        adminAuthClient
            .from("candidate_profile_enhance")
            .select("candidate_id, education_summary")
            .in("candidate_id", candidateIds),
        adminAuthClient
            .from("status_log")
            .select("jr_candidate_id, status, log_id")
            .in("jr_candidate_id", jrCandidateIds)
            .order("log_id", { ascending: true }),
    ]);

    // Maps
    const profileMap = new Map<string, any>((profilesRes.data ?? []).map((p: any) => [p.candidate_id, p]));
    const expByCandidate = groupExperiencesByCandidate(expData as ExperienceRow[]);
    const enhanceMap = new Map<string, any>((enhanceRes.data ?? []).map((e: any) => [e.candidate_id, e]));

    // Latest status per jr_candidate_id (last row wins since sorted asc)
    const statusMap = new Map<string, string>();
    for (const s of (statusRes.data ?? [])) {
        statusMap.set(String((s as any).jr_candidate_id), (s as any).status);
    }

    const jrCandMap = new Map<string, any>(jrCandidates.map((j: any) => [j.candidate_id, j]));

    // Collect all unique company_ids from latest experience per candidate
    const companyIds = [...new Set(
        candidateIds.flatMap(cId => {
            const exps = expByCandidate.get(cId) ?? [];
            const primary = pickPrimaryExperience(exps);
            return primary?.company_id != null ? [(primary as any).company_id as number] : [];
        })
    )];

    const companyMasterRes = companyIds.length
        ? await adminAuthClient
              .from("company_master")
              .select("company_id, group, rating, set")
              .in("company_id", companyIds)
        : { data: [] as any[] };
    const companyMap = new Map<number, any>((companyMasterRes.data ?? []).map((c: any) => [c.company_id, c]));

    // Build full candidate rows
    const allCandidates: CandidateForReport[] = candidateIds.map(cId => {
        const profile = profileMap.get(cId) ?? {} as any;
        const jrRow   = jrCandMap.get(cId)!;
        const exps    = expByCandidate.get(cId) ?? [];
        const latest  = pickPrimaryExperience(exps) as (ExperienceRow & { company_id?: number }) | undefined;
        const company = latest?.company_id != null ? companyMap.get(latest.company_id as number) : null;
        const enhance = enhanceMap.get(cId);

        return {
            candidate_id:     cId,
            name:             profile.name ?? cId,
            photo_url:        profile.photo ?? null,
            linkedin:         profile.linkedin ?? null,
            age:              profile.age ?? null,
            age_source:       profile.age_source ?? null,
            gender:           profile.gender ?? null,
            nationality:      profile.nationality ?? null,
            job_function:     profile.job_function ?? null,
            candidate_status: profile.candidate_status ?? null,
            position:         latest?.position ?? null,
            company:          latest?.company ?? null,
            company_id:       (latest as any)?.company_id ?? null,
            location:         latest?.country ?? null,
            group:            company?.group ?? null,
            rating:           company?.rating ?? null,
            education:        formatEducationHeadline(enhance?.education_summary) || null,
            experience_history: formatExperienceHistory(exps, 5),
            rank:             jrRow.rank ?? 999,
            list_type:        jrRow.list_type ?? "Longlist",
            // Pipeline status (status_log) takes priority; fall back to "Too Senior"
            // from candidate_status when no pipeline status exists yet. "Too Senior"
            // is a profile-level tag (Candidate Profile.candidate_status[]), not a
            // status_master entry — so we check candidate_status directly here.
            latest_status:    statusMap.get(String(jrRow.jr_candidate_id))
                ?? (Array.isArray(profile.candidate_status) && profile.candidate_status.includes("Too Senior")
                    ? "Too Senior"
                    : null),
            score:            0,
        };
    });

    const topProfileCandidates = allCandidates
        .filter(c => (c.list_type ?? "").toLowerCase().includes("top"))
        .sort((a, b) => a.rank - b.rank);

    const internalCandidates = allCandidates.filter(
        c => Array.isArray(c.candidate_status) && c.candidate_status.includes("Internal Candidate")
    );

    const totalCompanies = new Set(allCandidates.map(c => c.company).filter(Boolean)).size;

    return {
        jr,
        allCandidates,
        topProfileCandidates,
        internalCandidates,
        totalCandidates: candidateIds.length,
        topProfileCount: topProfileCandidates.length,
        totalCompanies,
        statusColors,
    };
}

// ── Main export ───────────────────────────────────────────────────────────────
export async function generateJRReportPPTX(
    jrId: string,
): Promise<{ base64: string; filename: string }> {
    const data = await fetchJRReportData(jrId);
    const jr = data.jr;
    const jrPosition = jr.position_jr || jrId;
    const dateStr = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

    const pptx = new PptxGenJS();
    pptx.layout  = "LAYOUT_WIDE";
    pptx.author  = "CG Talent Hub";
    pptx.company = "CG Talent Hub";
    pptx.subject = `JR Candidate Report — ${jrId}`;
    pptx.title   = `${jrId} Candidate Report`;

    // Slide 1: Cover
    addCoverSlide(pptx, jrId, jrPosition, data.totalCandidates, dateStr);

    // Slide 2: The Brief (position + BU/sub BU/type + JD)
    await addBriefSlide(pptx, jr);

    // Slide 3: Summary Mapping
    addSummaryMappingSlide(pptx, {
        jrPosition,
        allCandidates: data.allCandidates,
        topProfileCount: data.topProfileCount,
        jrId,
    });

    // Section 01: Top Profile short cards
    if (data.topProfileCandidates.length > 0) {
        addSectionCoverSlide(
            pptx,
            "Section 01",
            "Short Profile Potential Candidates",
            "Recruiter-curated top profiles for this role.",
        );
        await addShortProfileCardsSlides(
            pptx,
            data.topProfileCandidates,
            "Short Profile — Potential Candidates",
            data.statusColors,
        );
    }

    // Section 02: Internal Candidates (if any)
    if (data.internalCandidates.length > 0) {
        addSectionCoverSlide(
            pptx,
            "Section 02",
            "Internal Candidates",
            "Candidates currently within the organisation.",
        );
        await addShortProfileCardsSlides(
            pptx,
            data.internalCandidates,
            "Internal Candidates",
            data.statusColors,
        );
    }

    // Appendix: Long List (all candidates, bucketed)
    if (data.allCandidates.length > 0) {
        addSectionCoverSlide(
            pptx,
            "Appendix",
            "The Long List",
            "Every candidate considered for this role.",
        );
        addLongListSlide(
            pptx,
            bucketLongList(data.allCandidates, data.statusColors),
            `Long List — ${data.totalCandidates} Candidates`,
            data.statusColors,
        );
    }

    const base64 = await pptx.write({ outputType: "base64" }) as string;
    const filename = `${jrId}_report_${new Date().toISOString().slice(0, 10)}.pptx`;
    return { base64, filename };
}
