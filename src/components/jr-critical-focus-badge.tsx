"use client";

import { useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { updateJRCriticalFocus } from "@/app/actions/requisitions";
import { toast } from "@/lib/notifications";

export type CriticalFocus = "Critical role" | null;

export const CRITICAL_FOCUS_FILTER_OPTIONS = ["Critical role", "Not critical"];

/** Filter helper shared by JR Table + Pending Tasks: options are "Critical role" / "Not critical". */
export function matchesCriticalFilter(value: string | null | undefined, selected: string[]): boolean {
    if (selected.length === 0) return true;
    return selected.includes(value === "Critical role" ? "Critical role" : "Not critical");
}

/**
 * JR priority flag badge — click to switch between "Critical role" and blank
 * (same interaction as Top profile / Longlist in JR Manage). Saves immediately.
 */
export function JRCriticalFocusBadge({
    jrId,
    value,
    onChange,
}: {
    jrId: string;
    value: string | null | undefined;
    onChange: (next: CriticalFocus) => void;
}) {
    const [saving, setSaving] = useState(false);
    const isCritical = value === "Critical role";

    const set = async (next: CriticalFocus) => {
        if ((next ?? null) === (isCritical ? "Critical role" : null)) return;
        setSaving(true);
        const prev: CriticalFocus = isCritical ? "Critical role" : null;
        onChange(next); // optimistic
        const res = await updateJRCriticalFocus(jrId, next);
        if (!res.success) {
            onChange(prev);
            toast.error(res.error || "Failed to update Critical Focus");
        }
        setSaving(false);
    };

    if (saving) return <Loader2 className="h-4 w-4 animate-spin text-primary" />;

    // Native select box (same look as the Status column) so it's obvious it can be changed.
    return (
        <div className="relative inline-flex items-center">
            <select
                title="Set Critical Focus"
                className={cn(
                    "text-xs font-bold h-8 pl-3 pr-7 rounded-lg border appearance-none focus:outline-none transition-all cursor-pointer whitespace-nowrap",
                    isCritical
                        ? "bg-red-50 text-red-700 border-red-200 hover:border-red-300"
                        : "bg-white text-slate-400 border-slate-200 hover:border-slate-300"
                )}
                value={isCritical ? "Critical role" : ""}
                onChange={(e) => set(e.target.value === "Critical role" ? "Critical role" : null)}
            >
                <option value="">-</option>
                <option value="Critical role">Critical role</option>
            </select>
            <ChevronDown className={cn("pointer-events-none absolute right-2 h-3.5 w-3.5", isCritical ? "text-red-500" : "text-slate-400")} />
        </div>
    );
}
