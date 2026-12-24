"use client";

import React, { useState, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RefreshCw, MapPin, Building, Calendar, AlertTriangle, Search, ExternalLink, ArrowUpDown, ArrowUp, ArrowDown, Briefcase, Layers, ClipboardList, CheckCircle2, ChevronDown, ChevronUp, AlertCircle } from "lucide-react";
import { getPendingJRs, refreshJRCandidates, getStaleJRCandidates } from "@/app/actions/pending-tasks-actions";
import { AgingCandidateTable } from "@/components/reports/AgingCandidateTable";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { JRCriticalFocusBadge, CRITICAL_FOCUS_FILTER_OPTIONS, matchesCriticalFilter } from "@/components/jr-critical-focus-badge";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// Helper for formatting date as dd - Mmm - YYYY
function formatDate(dateString: string | null) {
    if (!dateString) return "N/A";
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return dateString;
    const day = String(d.getDate()).padStart(2, '0');
    const month = d.toLocaleString('en-US', { month: 'short' });
    const year = d.getFullYear();
    return `${day} - ${month} - ${year}`;
}

export default function JRMaintenanceBoard() {
    const [jrs, setJrs] = useState<any[]>([]);
    const [filteredJrs, setFilteredJrs] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState<string | null>(null);
    const [searchTerm, setSearchTerm] = useState("");
    const [sortConfig, setSortConfig] = useState<{ key: string, direction: 'asc' | 'desc' } | null>(null);
    const [selectedBUs, setSelectedBUs] = useState<string[]>([]);
    const [selectedSubBUs, setSelectedSubBUs] = useState<string[]>([]);
    const [selectedPositions, setSelectedPositions] = useState<string[]>([]);
    const [selectedAging, setSelectedAging] = useState<string[]>([]);
    const [selectedCritical, setSelectedCritical] = useState<string[]>([]);
    const [confirmJr, setConfirmJr] = useState<any | null>(null);
    // Expandable "over 6 months" candidate list per JR (fetched lazily, cached until reload/refresh)
    const [expandedJrId, setExpandedJrId] = useState<string | null>(null);
    const [staleByJr, setStaleByJr] = useState<Record<string, any[]>>({});
    const [loadingStaleJr, setLoadingStaleJr] = useState<string | null>(null);

    async function toggleStaleList(jrId: string) {
        if (expandedJrId === jrId) {
            setExpandedJrId(null);
            return;
        }
        setExpandedJrId(jrId);
        if (staleByJr[jrId]) return;
        setLoadingStaleJr(jrId);
        const res = await getStaleJRCandidates(jrId);
        if (res.success) {
            setStaleByJr(prev => ({ ...prev, [jrId]: res.data as any[] }));
        } else {
            toast.error(`Failed to load candidates: ${res.error}`);
            setExpandedJrId(null);
        }
        setLoadingStaleJr(null);
    }

    const uniqueBUs = Array.from(new Set(jrs.map(jr => jr.bu).filter(Boolean))).sort() as string[];
    const uniqueSubBUs = Array.from(new Set(jrs.map(jr => jr.sub_bu).filter(Boolean))).sort() as string[];
    const uniquePositions = Array.from(new Set(jrs.map(jr => jr.position_jr).filter(Boolean))).sort() as string[];

    async function loadData() {
        setLoading(true);
        const res = await getPendingJRs();
        if (res.success) {
            setJrs(res.data);
            setFilteredJrs(res.data);
        } else {
            toast.error("Failed to load JR Maintenance Board");
        }
        setLoading(false);
    }

    useEffect(() => {
        loadData();
    }, []);

    useEffect(() => {
        let filtered = jrs;

        if (selectedBUs.length > 0) {
            filtered = filtered.filter(jr => selectedBUs.includes(jr.bu));
        }

        if (selectedSubBUs.length > 0) {
            filtered = filtered.filter(jr => selectedSubBUs.includes(jr.sub_bu));
        }

        if (selectedPositions.length > 0) {
            filtered = filtered.filter(jr => selectedPositions.includes(jr.position_jr));
        }

        if (selectedCritical.length > 0) {
            filtered = filtered.filter(jr => matchesCriticalFilter(jr.critical_focus, selectedCritical));
        }

        if (selectedAging.length > 0) {
            filtered = filtered.filter(jr => {
                const isOver6 = jr.agingMonths >= 6;
                if (selectedAging.includes("Over 6 Months") && isOver6) return true;
                if (selectedAging.includes("Under 6 Months") && !isOver6) return true;
                return false;
            });
        }

        if (searchTerm) {
            const term = searchTerm.toLowerCase();
            filtered = filtered.filter(jr => 
                (jr.jr_id?.toLowerCase() || "").includes(term) ||
                (jr.position_jr?.toLowerCase() || "").includes(term) ||
                (jr.bu?.toLowerCase() || "").includes(term) ||
                (jr.sub_bu?.toLowerCase() || "").includes(term)
            );
        }

        setFilteredJrs(filtered);
    }, [searchTerm, jrs, selectedBUs, selectedSubBUs, selectedPositions, selectedAging, selectedCritical]);

    const toggleBU = (val: string) => {
        setSelectedBUs(prev => prev.includes(val) ? prev.filter(x => x !== val) : [...prev, val]);
    };

    const toggleSubBU = (val: string) => {
        setSelectedSubBUs(prev => prev.includes(val) ? prev.filter(x => x !== val) : [...prev, val]);
    };

    const togglePosition = (val: string) => {
        setSelectedPositions(prev => prev.includes(val) ? prev.filter(x => x !== val) : [...prev, val]);
    };

    const toggleCritical = (val: string) => {
        setSelectedCritical(prev => prev.includes(val) ? prev.filter(x => x !== val) : [...prev, val]);
    };

    const toggleAging = (val: string) => {
        setSelectedAging(prev => prev.includes(val) ? prev.filter(x => x !== val) : [...prev, val]);
    };

    // Same filters as the main list, minus the Aging filter itself, so the badges
    // stay useful even when an Aging option is already selected.
    const preAgingFilteredJrs = jrs.filter(jr => {
        if (selectedBUs.length > 0 && !selectedBUs.includes(jr.bu)) return false;
        if (selectedSubBUs.length > 0 && !selectedSubBUs.includes(jr.sub_bu)) return false;
        if (selectedPositions.length > 0 && !selectedPositions.includes(jr.position_jr)) return false;
        if (!matchesCriticalFilter(jr.critical_focus, selectedCritical)) return false;
        if (searchTerm) {
            const term = searchTerm.toLowerCase();
            const matches =
                (jr.jr_id?.toLowerCase() || "").includes(term) ||
                (jr.position_jr?.toLowerCase() || "").includes(term) ||
                (jr.bu?.toLowerCase() || "").includes(term) ||
                (jr.sub_bu?.toLowerCase() || "").includes(term);
            if (!matches) return false;
        }
        return true;
    });
    const totalJrCount = preAgingFilteredJrs.length;
    const under6Count = preAgingFilteredJrs.filter(jr => jr.agingMonths < 6).length;
    const over6Count = preAgingFilteredJrs.filter(jr => jr.agingMonths >= 6).length;

    const handleSort = (key: string) => {
        let direction: 'asc' | 'desc' = 'asc';
        if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
            direction = 'desc';
        }
        setSortConfig({ key, direction });
    };

    const sortedJrs = [...filteredJrs].sort((a, b) => {
        // Critical role JRs always first, then the chosen sort
        const critA = a.critical_focus === 'Critical role' ? 0 : 1;
        const critB = b.critical_focus === 'Critical role' ? 0 : 1;
        if (critA !== critB) return critA - critB;
        if (!sortConfig) return 0;
        const { key, direction } = sortConfig;
        
        let aVal = a[key];
        let bVal = b[key];
        
        // Handle dates
        if (key === 'agingStart') {
            aVal = new Date(aVal).getTime();
            bVal = new Date(bVal).getTime();
        }

        if (aVal < bVal) {
            return direction === 'asc' ? -1 : 1;
        }
        if (aVal > bVal) {
            return direction === 'asc' ? 1 : -1;
        }
        return 0;
    });

    const SortIcon = ({ columnKey }: { columnKey: string }) => {
        if (sortConfig?.key !== columnKey) return <ArrowUpDown className="ml-1 h-3 w-3 inline text-slate-400 opacity-50" />;
        return sortConfig.direction === 'asc' 
            ? <ArrowUp className="ml-1 h-3 w-3 inline text-indigo-600" /> 
            : <ArrowDown className="ml-1 h-3 w-3 inline text-indigo-600" />;
    };

    const handleRefresh = async (jrId: string) => {
        setRefreshing(jrId);
        toast.promise(refreshJRCandidates(jrId), {
            loading: "Triggering candidate refresh and updating aging...",
            success: (data) => {
                if (data.success) {
                    setStaleByJr(prev => { const { [jrId]: _drop, ...rest } = prev; return rest; });
                    setExpandedJrId(prev => (prev === jrId ? null : prev));
                    loadData(); // Reload to reflect new aging
                    return `Successfully refreshed ${data.count} candidates!`;
                }
                throw new Error(data.error);
            },
            error: (err) => `Failed to refresh: ${err.message}`,
            finally: () => setRefreshing(null)
        });
    };

    if (loading) {
        return (
            <Card className="border-none shadow-xl rounded-3xl bg-white overflow-hidden animate-pulse">
                <CardHeader>
                    <div className="h-6 w-1/3 bg-slate-200 rounded-lg mb-2"></div>
                    <div className="h-4 w-1/2 bg-slate-100 rounded-lg"></div>
                </CardHeader>
                <CardContent className="h-[400px]"></CardContent>
            </Card>
        );
    }

    return (
        <div className="flex flex-col gap-6">
            {/* JR Aging KPI cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
                <Card className="relative overflow-hidden group border-none bg-white ring-1 ring-slate-200 shadow-xl transition-all hover:shadow-2xl">
                    <CardHeader className="pb-2">
                        <CardTitle className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Total JR</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-5xl font-black tracking-tighter text-slate-900">
                            {totalJrCount.toLocaleString()}
                        </div>
                        <div className="mt-4 text-[10px] font-bold text-slate-400 uppercase tracking-wide">Job Requisitions</div>
                    </CardContent>
                    <div className="absolute top-0 right-0 p-6 opacity-5 group-hover:scale-110 transition-transform">
                        <ClipboardList className="w-12 h-12" />
                    </div>
                </Card>

                <Card className="relative overflow-hidden group border-none bg-white ring-1 ring-slate-200 shadow-xl transition-all hover:shadow-2xl">
                    <CardHeader className="pb-2">
                        <CardTitle className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Under 6 Months</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-5xl font-black tracking-tighter text-slate-900">
                            {under6Count.toLocaleString()}
                        </div>
                        <div className="mt-4 text-[10px] font-bold text-slate-400 uppercase tracking-wide">Recently Refreshed</div>
                    </CardContent>
                    <div className="absolute top-0 right-0 p-6 opacity-5 group-hover:scale-110 transition-transform">
                        <CheckCircle2 className="w-12 h-12" />
                    </div>
                </Card>

                <Card className="relative overflow-hidden group border-none bg-white ring-1 ring-slate-200 shadow-xl transition-all hover:shadow-2xl">
                    <CardHeader className="pb-2">
                        <CardTitle className="text-[10px] font-black text-amber-500 uppercase tracking-widest">Over 6 Months</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-5xl font-black tracking-tighter text-slate-900">
                            {over6Count.toLocaleString()}
                        </div>
                        <div className="mt-4 text-[10px] font-bold text-slate-400 uppercase tracking-wide">Needs Refresh</div>
                    </CardContent>
                    <div className="absolute top-0 right-0 p-6 opacity-5 group-hover:scale-110 transition-transform">
                        <AlertTriangle className="w-12 h-12" />
                    </div>
                </Card>
            </div>

        <Card className="border-none shadow-xl rounded-3xl bg-white overflow-hidden">
            <CardHeader className="bg-slate-50 border-b border-slate-100 px-8 py-6 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                <div>
                    <CardTitle className="text-xl font-black tracking-tight text-slate-800">JR Maintenance Board</CardTitle>
                    <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider mt-1">
                        Manage active job requisitions and ensure candidate pools are fresh
                    </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto mt-2 xl:mt-0">
                    <FilterMultiSelect
                        label="Position"
                        icon={Briefcase}
                        options={uniquePositions}
                        selected={selectedPositions}
                        onChange={togglePosition}
                    />
                    <FilterMultiSelect
                        label="Business Unit"
                        icon={Building}
                        options={uniqueBUs}
                        selected={selectedBUs}
                        onChange={toggleBU}
                    />
                    <FilterMultiSelect
                        label="Sub BU"
                        icon={Layers}
                        options={uniqueSubBUs}
                        selected={selectedSubBUs}
                        onChange={toggleSubBU}
                    />
                    <FilterMultiSelect
                        label="Critical Focus"
                        icon={AlertCircle}
                        options={CRITICAL_FOCUS_FILTER_OPTIONS}
                        selected={selectedCritical}
                        onChange={toggleCritical}
                    />
                    <FilterMultiSelect
                        label="Aging"
                        icon={AlertTriangle}
                        options={["Over 6 Months", "Under 6 Months"]}
                        selected={selectedAging}
                        onChange={toggleAging}
                    />
                    <div className="relative w-full sm:w-64 shrink-0">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <Input 
                            placeholder="Search JR, Position, BU..." 
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="pl-9 bg-white border-slate-200 rounded-xl text-xs font-medium shadow-sm focus-visible:ring-indigo-500"
                        />
                    </div>
                </div>
            </CardHeader>
            <CardContent className="p-0">
                <div className="max-h-[600px] overflow-auto scrollbar-thin relative z-0">
                    <table className="w-full text-left text-[11px] border-collapse">
                        <thead className="bg-slate-900 text-slate-100 sticky top-0 z-20 shadow-[0_4px_6px_-1px_rgba(0,0,0,0.1)] outline outline-1 outline-slate-900">
                            <tr>
                                <th className="p-4 font-black uppercase tracking-widest min-w-[120px] cursor-pointer hover:bg-slate-800 transition-colors" onClick={() => handleSort('jr_id')}>
                                    JR Number <SortIcon columnKey="jr_id" />
                                </th>
                                <th className="p-4 font-black uppercase tracking-widest whitespace-nowrap">Critical Focus</th>
                                <th className="p-4 font-black uppercase tracking-widest min-w-[200px] cursor-pointer hover:bg-slate-800 transition-colors" onClick={() => handleSort('position_jr')}>
                                    Position <SortIcon columnKey="position_jr" />
                                </th>
                                <th className="p-4 font-black uppercase tracking-widest cursor-pointer hover:bg-slate-800 transition-colors" onClick={() => handleSort('bu')}>
                                    Business Unit <SortIcon columnKey="bu" />
                                </th>
                                <th className="p-4 font-black uppercase tracking-widest text-center cursor-pointer hover:bg-slate-800 transition-colors" onClick={() => handleSort('agingStart')}>
                                    Last Active <SortIcon columnKey="agingStart" />
                                </th>
                                <th className="p-4 font-black uppercase tracking-widest text-center cursor-pointer hover:bg-slate-800 transition-colors" onClick={() => handleSort('agingMonths')}>
                                    Aging <SortIcon columnKey="agingMonths" />
                                </th>
                                <th className="p-4 font-black uppercase tracking-widest text-center cursor-pointer hover:bg-slate-800 transition-colors" onClick={() => handleSort('candidateTotal')}>
                                    Candidate Profile Aging <SortIcon columnKey="candidateTotal" />
                                </th>
                                <th className="p-4 font-black uppercase tracking-widest text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {sortedJrs.map((jr) => {
                                const isStale = jr.agingMonths >= 6;
                                const isExpanded = expandedJrId === jr.jr_id;
                                return (
                                    <React.Fragment key={jr.jr_id}>
                                    <tr className="hover:bg-slate-50 transition-colors group">
                                        <td className="p-4">
                                            <Link 
                                                href={`/requisitions/manage?jr_id=${jr.jr_id}`}
                                                className="inline-flex items-center gap-1.5 font-black text-indigo-600 hover:text-indigo-800 transition-colors hover:underline"
                                            >
                                                {jr.jr_id}
                                                <ExternalLink className="h-3 w-3 opacity-50" />
                                            </Link>
                                        </td>
                                        <td className="p-4">
                                            <JRCriticalFocusBadge
                                                jrId={jr.jr_id}
                                                value={jr.critical_focus}
                                                onChange={(next) => setJrs(prev => prev.map(j => j.jr_id === jr.jr_id ? { ...j, critical_focus: next } : j))}
                                            />
                                        </td>
                                        <td className="p-4">
                                            <div className="font-bold text-slate-800 text-sm leading-tight">{jr.position_jr}</div>
                                        </td>
                                        <td className="p-4">
                                            <div className="flex items-center gap-1.5 font-bold text-slate-700">
                                                <Building className="h-3.5 w-3.5 text-slate-400" />
                                                {jr.bu}
                                            </div>
                                            <div className="flex items-center gap-1.5 text-slate-500 mt-1 uppercase tracking-tighter">
                                                <MapPin className="h-3 w-3 opacity-50" />
                                                {jr.sub_bu}
                                            </div>
                                        </td>
                                        <td className="p-4 text-center">
                                            <div className="inline-flex items-center gap-2 px-3 py-1 bg-slate-100 rounded-full font-bold text-slate-600">
                                                <Calendar className="h-3 w-3" />
                                                {formatDate(jr.agingStart)}
                                            </div>
                                        </td>
                                        <td className="p-4 text-center">
                                            {isStale ? (
                                                <div className="inline-flex items-center gap-1.5 text-white bg-red-600 border border-red-700 px-3 py-1 rounded-full font-black shadow-md">
                                                    <AlertTriangle className="h-4 w-4 animate-pulse drop-shadow-sm" />
                                                    {jr.agingMonths} Months
                                                </div>
                                            ) : (
                                                <span className="text-slate-400 font-bold">
                                                    {jr.agingMonths > 0 ? `${jr.agingMonths} Months` : '-'}
                                                </span>
                                            )}
                                        </td>
                                        <td className="p-4 text-center">
                                            {jr.candidateTotal > 0 ? (
                                                <div className="inline-flex items-center gap-2 text-[10px] font-bold">
                                                    <span className="text-slate-500">{jr.candidateTotal} total</span>
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                                                        {jr.candidateUnder6}
                                                    </span>
                                                    {jr.candidateOver6 > 0 ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => toggleStaleList(jr.jr_id)}
                                                            title="Show candidates over 6 months"
                                                            className={cn(
                                                                "inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 hover:bg-amber-200 transition-colors cursor-pointer",
                                                                isExpanded && "ring-2 ring-amber-400"
                                                            )}
                                                        >
                                                            {jr.candidateOver6}
                                                            {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                                                        </button>
                                                    ) : (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                                                            {jr.candidateOver6}
                                                        </span>
                                                    )}
                                                </div>
                                            ) : (
                                                <span className="text-slate-300 font-bold">-</span>
                                            )}
                                        </td>
                                        <td className="p-4 text-right">
                                            <Button
                                                onClick={() => setConfirmJr(jr)}
                                                disabled={refreshing === jr.jr_id}
                                                size="sm"
                                                variant="outline"
                                                className={cn(
                                                    "gap-2 font-bold uppercase tracking-widest text-[10px]",
                                                    isStale ? "border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700" : ""
                                                )}
                                            >
                                                <RefreshCw className={cn("h-3.5 w-3.5", refreshing === jr.jr_id && "animate-spin")} />
                                                {refreshing === jr.jr_id ? "Refreshing..." : "Refresh Candidates"}
                                            </Button>
                                        </td>
                                    </tr>
                                    {isExpanded && (
                                        <tr className="bg-slate-50/60">
                                            <td colSpan={8} className="p-4">
                                                <div className="mb-3 text-[10px] font-black uppercase tracking-widest text-amber-600">
                                                    {jr.jr_id} · candidates with profile over 6 months
                                                    {staleByJr[jr.jr_id] ? ` (${staleByJr[jr.jr_id].length})` : ""}
                                                </div>
                                                <AgingCandidateTable
                                                    candidates={staleByJr[jr.jr_id] || []}
                                                    loading={loadingStaleJr === jr.jr_id}
                                                    hideSelection
                                                />
                                            </td>
                                        </tr>
                                    )}
                                    </React.Fragment>
                                );
                            })}
                            {filteredJrs.length === 0 && (
                                <tr>
                                    <td colSpan={8} className="p-12 text-center text-slate-400 font-bold uppercase tracking-widest">
                                        {searchTerm ? "No results match your search" : "No pending job requisitions found"}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </CardContent>
        </Card>

        <AlertDialog open={!!confirmJr} onOpenChange={(open) => !open && setConfirmJr(null)}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Refresh candidates over 6 months?</AlertDialogTitle>
                    <AlertDialogDescription>
                        This will send the <strong>{confirmJr?.candidateOver6 ?? 0}</strong> candidate{(confirmJr?.candidateOver6 ?? 0) === 1 ? "" : "s"} in{" "}
                        <strong>{confirmJr?.jr_id}</strong> whose profile aging is over 6 months to n8n for a refresh.
                        Candidates already under 6 months will not be touched.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                        onClick={() => {
                            const jrId = confirmJr?.jr_id;
                            setConfirmJr(null);
                            if (jrId) handleRefresh(jrId);
                        }}
                    >
                        Confirm Refresh
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
        </div>
    );
}
