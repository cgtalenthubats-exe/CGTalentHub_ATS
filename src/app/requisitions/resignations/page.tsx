"use client";

import React, { useEffect, useState } from "react";
import { getEmploymentRecords } from "@/app/actions/employment";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow
} from "@/components/ui/table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
    LogOut,
    Search,
    Building2,
    Calendar,
    ArrowLeft,
    ScrollText,
    History,
    Briefcase,
    FileDown,
    Linkedin,
    Loader2
} from "lucide-react";
import * as XLSX from "xlsx";
import { triggerCandidateRefresh } from "@/app/actions/n8n-actions";
import { toast } from "@/lib/notifications";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { AtsBreadcrumb } from "@/components/ats-breadcrumb";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Pencil, PieChart, Users } from "lucide-react";
import { EditResignationDialog } from "@/components/edit-resignation-dialog";
import { getEmploymentCounts } from "@/app/actions/employment";
import { parseAnyDate, formatDateForDisplay } from "@/lib/date-utils";
import {
    PieChart as RePieChart,
    Pie,
    Cell,
    ResponsiveContainer,
    Tooltip as ReTooltip,
    Legend
} from "recharts";
import { MonthRangePicker } from "@/components/month-range-picker";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { ActiveFilterChips } from "@/components/ui/active-filter-chips";

function calculateYoS(hireDate: string, resignDate: string) {
    if (!hireDate || !resignDate) return "N/A";
    const start = parseAnyDate(hireDate);
    const end = parseAnyDate(resignDate);

    if (!start || !end) return "N/A";

    let years = end.getFullYear() - start.getFullYear();
    let months = end.getMonth() - start.getMonth();
    if (months < 0) {
        years--;
        months += 12;
    }
    return `${years}y ${months}m`;
}

export default function ResignationsPage() {
    const [records, setRecords] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState("");
    const [selectedRecord, setSelectedRecord] = useState<any>(null);
    const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
    const [buFilters, setBuFilters] = useState<string[]>([]);
    const [resignYearFilters, setResignYearFilters] = useState<string[]>([]);
    const [reasonFilters, setReasonFilters] = useState<string[]>([]);
    const [fromMonth, setFromMonth] = useState("");
    const [toMonth, setToMonth] = useState("");

    const [counts, setCounts] = useState({ active: 0, resigned: 0 });
    const [refreshingId, setRefreshingId] = useState<string | null>(null);

    // Re-pull the LinkedIn profile for one resigned candidate (n8n "Candidate Refresh").
    const refreshProfile = async (r: any) => {
        if (!r.candidate_id || !r.linkedIn) return;
        setRefreshingId(r.employment_record_id);
        try {
            const res = await triggerCandidateRefresh(
                [{ id: r.candidate_id, name: r.candidate_name, linkedin: r.linkedIn }],
                "Resignation Table"
            );
            if (res.success) toast.success(`Refresh started for ${r.candidate_name}`);
            else toast.error("Refresh failed: " + res.error);
        } finally {
            setRefreshingId(null);
        }
    };

    // Exports exactly what the table is showing (current filters/search applied), as .xlsx
    // like the other recent exports (Pre-Screen, Salary Benchmark, JR report).
    const exportXLSX = () => {
        const rows = filteredRecords.map((r: any) => ({
            jr_id: r.jr_id || '',
            position: r.position || '',
            candidate_id: r.candidate_id || '',
            candidate_name: r.candidate_name || '',
            bu: r.bu || '',
            sub_bu: r.sub_bu || '',
            start_date: r.hire_date || '',
            resign_date: r.resign_date || '',
            yos: r.hire_date && r.resign_date ? calculateYoS(r.hire_date, r.resign_date) : '',
            resignation_reason: r.resignation_reason || r.resignation_reason_test || '',
            company_destination: r.company_destination || '',
            new_position: r.new_position || '',
            tracking_status: r.tracking_status || '',
            resign_note: r.resign_note || '',
            linkedin: r.linkedIn || '',
        }));
        const ws = XLSX.utils.json_to_sheet(rows);
        ws['!cols'] = [10, 34, 12, 26, 8, 8, 12, 12, 8, 24, 26, 28, 14, 40, 40].map(wch => ({ wch }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Resignations");
        XLSX.writeFile(wb, `resignations-${new Date().toISOString().slice(0, 10)}.xlsx`);
    };

    const router = useRouter();

    const loadRecords = async () => {
        setLoading(true);
        const [data, stats] = await Promise.all([
            getEmploymentRecords('Resigned'),
            getEmploymentCounts()
        ]);
        setRecords(data);
        setCounts(stats);
        setLoading(false);
    };

    useEffect(() => {
        loadRecords();
    }, []);

    const filteredRecords = records.filter(r => {
        const matchesSearch = r.candidate_name?.toLowerCase().includes(search.toLowerCase()) ||
            r.position?.toLowerCase().includes(search.toLowerCase()) ||
            r.jr_id?.toLowerCase().includes(search.toLowerCase());

        const matchesBU = buFilters.length === 0 || buFilters.includes(r.bu);
        const matchesYear = resignYearFilters.length === 0 || (r.resign_date && resignYearFilters.includes(new Date(r.resign_date).getFullYear().toString()));
        const currentReason = r.resignation_reason || r.resignation_reason_test || "Other";
        const matchesReason = reasonFilters.length === 0 || reasonFilters.includes(currentReason);
        const resignMon = r.resign_date ? r.resign_date.slice(0, 7) : "";
        const matchesPeriod = (!fromMonth && !toMonth) || (resignMon && (!fromMonth || resignMon >= fromMonth) && (!toMonth || resignMon <= toMonth));

        return matchesSearch && matchesBU && matchesYear && matchesReason && matchesPeriod;
    });

    const uniqueBUs = Array.from(new Set(records.map(r => r.bu).filter(Boolean))).sort();
    const uniqueResignYears = Array.from(new Set(records.map(r => r.resign_date ? new Date(r.resign_date).getFullYear().toString() : null).filter(Boolean) as string[])).sort((a, b) => Number(b) - Number(a));
    const uniqueReasons = Array.from(new Set(records.map(r => r.resignation_reason || r.resignation_reason_test || "Other"))).sort();

    return (
        <div className="mx-auto p-6 space-y-8 w-full max-w-[95%] animate-in fade-in duration-500">
            {/* Header Area */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                    <AtsBreadcrumb
                        items={[
                            { label: 'Job Requisition Menu', href: '/requisitions' },
                            { label: 'Resignation Table' }
                        ]}
                    />
                    <h1 className="text-3xl font-black text-slate-900 flex items-center gap-3">
                        <div className="p-2 bg-red-100 rounded-xl">
                            <LogOut className="w-8 h-8 text-red-600" />
                        </div>
                        Resignation Table
                    </h1>
                    <p className="text-slate-500 font-medium">History of employee resignations and departure reasons.</p>
                </div>

                <div className="flex flex-col md:flex-row items-center gap-3">
                    {/* BU Filter */}
                    <FilterMultiSelect
                        label="Business Unit"
                        options={uniqueBUs}
                        selected={buFilters}
                        onChange={(v) => setBuFilters(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                    />

                    {/* Resign Year Filter */}
                    <FilterMultiSelect
                        label="Resign Year"
                        options={uniqueResignYears}
                        selected={resignYearFilters}
                        onChange={(v) => setResignYearFilters(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                    />

                    {/* Reason Filter */}
                    <FilterMultiSelect
                        label="Reason"
                        options={uniqueReasons}
                        selected={reasonFilters}
                        onChange={(v) => setReasonFilters(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                    />

                    {/* Period Range Filter */}
                    <MonthRangePicker
                        fromMonth={fromMonth}
                        toMonth={toMonth}
                        onFromChange={setFromMonth}
                        onToChange={setToMonth}
                    />

                    <div className="relative w-full md:w-80">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <Input
                            placeholder="Search name, position..."
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            className="pl-10 h-12 bg-white border-slate-200 rounded-2xl shadow-sm focus:ring-primary/20 transition-all font-medium"
                        />
                    </div>

                    <Button variant="outline" className="h-12 rounded-2xl" disabled={filteredRecords.length === 0} onClick={exportXLSX}>
                        <FileDown className="mr-2 h-4 w-4" /> Export Excel
                    </Button>
                </div>
            </div>

            <ActiveFilterChips groups={[
                { label: "Business Unit", values: buFilters, onRemove: v => setBuFilters(prev => prev.filter(x => x !== v)) },
                { label: "Resign Year", values: resignYearFilters, onRemove: v => setResignYearFilters(prev => prev.filter(x => x !== v)) },
                { label: "Reason", values: reasonFilters, onRemove: v => setReasonFilters(prev => prev.filter(x => x !== v)) },
            ]} />

            {/* Row 1: Key Metric (Matching Placements Style) */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card className="border-none shadow-2xl bg-slate-900 text-white rounded-[2.5rem] overflow-hidden group">
                    <CardContent className="p-8 flex items-center justify-between relative h-full min-h-[160px]">
                        <div className="absolute top-0 right-0 w-32 h-32 bg-white/5 rounded-full -mr-16 -mt-16 group-hover:scale-150 transition-transform duration-700 pointer-events-none" />
                        <div>
                            <p className="text-slate-400 text-xs font-black uppercase tracking-widest mb-1">Total Resigned</p>
                            <h3 className="text-5xl font-black tracking-tighter">{records.length}</h3>
                        </div>
                        <Users className="w-16 h-16 text-white/10 -rotate-12 group-hover:rotate-0 transition-transform duration-500" />
                    </CardContent>
                </Card>
                <div className="hidden md:block col-span-2 bg-slate-50/30 rounded-[2.5rem] border-2 border-dashed border-slate-100 flex items-center justify-center">
                    <p className="text-slate-300 font-black uppercase tracking-[0.3em] text-[10px]">Statistical Overview & Resignation Trends</p>
                </div>
            </div>

            {/* Row 2: Detailed Analytics */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* 1. Tenure Breakdown Table */}
                <Card className="lg:col-span-2 border-none shadow-xl bg-white rounded-[2.5rem] overflow-hidden border border-slate-100">
                    <CardHeader className="pb-3 border-b border-slate-50 px-8 pt-8">
                        <CardTitle className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-400 flex items-center gap-2">
                            <History className="w-4 h-4 text-indigo-500" /> Resigned Reason vs Tenure
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="p-0">
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader className="bg-slate-50/50">
                                    <TableRow className="hover:bg-transparent border-slate-100">
                                        <TableHead className="py-4 px-8 font-black text-slate-600 text-[13px] tracking-widest uppercase">Resigned Reason</TableHead>
                                        <TableHead className="py-4 font-black text-center text-slate-600 text-[13px] tracking-widest uppercase">{'<1Y'}</TableHead>
                                        <TableHead className="py-4 font-black text-center text-slate-600 text-[13px] tracking-widest uppercase">1-2Y</TableHead>
                                        <TableHead className="py-4 font-black text-center text-slate-600 text-[13px] tracking-widest uppercase">3-5Y</TableHead>
                                        <TableHead className="py-4 font-black text-center text-slate-600 text-[13px] tracking-widest uppercase">6-9Y</TableHead>
                                        <TableHead className="py-4 font-black text-center text-slate-600 text-[13px] tracking-widest uppercase">10Y+</TableHead>
                                        <TableHead className="py-4 pr-8 font-black text-center text-indigo-600 text-[13px] tracking-widest uppercase">Total</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {getResignationBreakdown(records)
                                        .slice()
                                        .sort((a: any, b: any) => a.reason.localeCompare(b.reason))
                                        .map((row: any, idx: number) => {
                                            const isSelected = reasonFilters.includes(row.reason);
                                            return (
                                                <TableRow
                                                    key={idx}
                                                    onClick={() => setReasonFilters(prev => isSelected ? prev.filter(x => x !== row.reason) : [...prev, row.reason])}
                                                    className={cn(
                                                        "cursor-pointer transition-all border-slate-50",
                                                        isSelected ? "bg-indigo-50/50 hover:bg-indigo-50" : "hover:bg-slate-50/80"
                                                    )}
                                                >
                                                    <TableCell className="py-3 px-8">
                                                        <span className={cn("text-[15px] font-bold", isSelected ? "text-indigo-600" : "text-slate-700")}>
                                                            {row.reason}
                                                        </span>
                                                    </TableCell>
                                                    <TableCell className="py-3 text-center text-slate-500 font-medium text-[15px]">{row.lessThan1 || '—'}</TableCell>
                                                    <TableCell className="py-3 text-center text-slate-500 font-medium text-[15px]">{row.oneToTwo || '—'}</TableCell>
                                                    <TableCell className="py-3 text-center text-slate-500 font-medium text-[15px]">{row.threeToFive || '—'}</TableCell>
                                                    <TableCell className="py-3 text-center text-slate-500 font-medium text-[15px]">{row.sixToNine || '—'}</TableCell>
                                                    <TableCell className="py-3 text-center text-slate-500 font-medium text-[15px]">{row.tenPlus || '—'}</TableCell>
                                                    <TableCell className="py-3 pr-8 text-center">
                                                        <Badge variant="secondary" className={cn(
                                                            "font-black text-[13px] px-3 py-1",
                                                            isSelected ? "bg-indigo-600 text-white" : "bg-indigo-50 text-indigo-600"
                                                        )}>
                                                            {row.total}
                                                        </Badge>
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })}
                                </TableBody>
                            </Table>
                        </div>
                    </CardContent>
                </Card>

                {/* 2. Donut Chart */}
                <Card className="lg:col-span-1 border-none shadow-xl bg-white rounded-[2.5rem] overflow-hidden border border-slate-100">
                    <CardHeader className="pb-3 border-b border-slate-50 px-8 pt-8">
                        <CardTitle className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-400 flex items-center gap-2">
                            <PieChart className="w-4 h-4 text-indigo-500" /> Reason Distribution
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="p-4 px-8 pb-8">
                        <div className="h-[280px] w-full mt-2">
                            <ResponsiveContainer width="100%" height="100%">
                                <RePieChart>
                                    <Pie
                                        data={(() => {
                                            const breakdown = getResignationBreakdown(records)
                                                .slice()
                                                .sort((a: any, b: any) => a.reason.localeCompare(b.reason));
                                            return breakdown.map(b => ({ name: b.reason, value: b.total }));
                                        })()}
                                        cx="50%"
                                        cy="45%"
                                        innerRadius={60}
                                        outerRadius={85}
                                        paddingAngle={5}
                                        dataKey="value"
                                        label={({ value }) => `${value}`}
                                        labelLine={false}
                                    >
                                        {[
                                            "#6366f1",
                                            "#10b981",
                                            "#f59e0b",
                                            "#ef4444",
                                            "#8b5cf6",
                                            "#3b82f6"
                                        ].map((color, idx) => (
                                            <Cell key={`cell-${idx}`} fill={color} />
                                        ))}
                                    </Pie>
                                    <ReTooltip
                                        formatter={(value: any, name: any) => [value, name]}
                                        contentStyle={{ borderRadius: '1rem', border: 'none', boxShadow: '0 20px 25px -5px rgb(0 0 0 / 0.1)', fontWeight: 'bold', fontSize: '11px' }}
                                    />
                                    <Legend
                                        layout="horizontal"
                                        align="center"
                                        verticalAlign="bottom"
                                        wrapperStyle={{ paddingTop: '20px' }}
                                        formatter={(value: any, entry: any) => (
                                            <span style={{ fontSize: '9px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                {value}
                                            </span>
                                        )}
                                    />
                                </RePieChart>
                            </ResponsiveContainer>
                        </div>
                    </CardContent>
                </Card>
            </div>

            {/* Table Area */}
            <Card className="border-none shadow-2xl shadow-slate-200/50 rounded-[2.5rem] overflow-hidden bg-white">
                <CardContent className="p-0">
                    <div className="overflow-x-auto">
                        <Table className="min-w-[1400px]">
                            <TableHeader className="bg-slate-50/50">
                                <TableRow className="hover:bg-transparent border-slate-100">
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6 pl-8">Name & Position</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6 whitespace-nowrap">Business Unit</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6 text-indigo-600 whitespace-nowrap">YoS</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6">Resigned Date</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6">Reason</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6">Company Destination</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6">New Position</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6">Track Status</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6">Notes</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-xs tracking-widest py-6 pr-8 text-right">Action</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {loading ? (
                                    <TableRow><TableCell colSpan={10} className="h-64 text-center text-slate-400 font-bold uppercase tracking-widest">Loading Records...</TableCell></TableRow>
                                ) : filteredRecords.length === 0 ? (
                                    <TableRow><TableCell colSpan={10} className="h-64 text-center text-slate-400 font-bold uppercase tracking-widest">No resignation history found</TableCell></TableRow>
                                ) : filteredRecords.map((r) => (
                                    <TableRow key={r.employment_record_id} className="group hover:bg-slate-50/50 transition-colors border-slate-100">
                                        <TableCell className="py-6 pl-8">
                                            <div className="flex items-center gap-4">
                                                <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 font-bold shadow-sm">
                                                    {r.candidate_name?.charAt(0)}
                                                </div>
                                                <div className="flex flex-col">
                                                    <span className="font-black text-slate-800 text-sm mb-1">{r.candidate_name}</span>
                                                    <span className="text-xs font-bold text-slate-400 flex items-center gap-1">
                                                        <Briefcase className="w-3.5 h-3.5" /> {r.position} ({r.jr_id})
                                                    </span>
                                                </div>
                                            </div>
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            <div className="flex flex-col">
                                                <span className="font-bold text-slate-700 text-sm uppercase">{r.bu || 'N/A'}</span>
                                                <span className="text-[10px] font-black text-slate-400 uppercase tracking-tighter">{r.sub_bu}</span>
                                            </div>
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            {r.hire_date && r.resign_date ? (
                                                <span className="text-xs font-bold text-indigo-600 bg-indigo-50 px-3 py-1.5 rounded-lg border border-indigo-100 uppercase">
                                                    {calculateYoS(r.hire_date, r.resign_date)}
                                                </span>
                                            ) : (
                                                <span className="text-slate-300 text-xs font-bold italic">N/A</span>
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-2 text-slate-600 whitespace-nowrap">
                                                <Calendar className="w-4 h-4 text-red-400" />
                                                <span className="text-sm font-bold">{formatDateForDisplay(r.resign_date)}</span>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="max-w-[120px]">
                                                <Badge variant="outline" className="border-slate-200 text-slate-600 font-bold text-[10px] uppercase py-1 px-2">
                                                    {r.resignation_reason || r.resignation_reason_test || 'Unspecified'}
                                                </Badge>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex flex-col max-w-[150px]">
                                                {r.company_destination ? (
                                                    <span className="font-bold text-slate-700 text-sm truncate">{r.company_destination}</span>
                                                ) : (
                                                    <span className="text-slate-300 font-bold text-xs italic">Awaiting Update</span>
                                                )}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex flex-col max-w-[150px]">
                                                {r.new_position ? (
                                                    <span className="text-xs font-black text-slate-400 uppercase tracking-tighter truncate">{r.new_position}</span>
                                                ) : (
                                                    <span className="text-slate-300 font-bold text-[10px] italic">—</span>
                                                )}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex flex-col gap-1">
                                                <Badge className={cn(
                                                    "w-fit text-[9px] font-black px-2 py-0.5 uppercase tracking-tighter shadow-none border-none",
                                                    r.tracking_status === 'manual' ? "bg-emerald-100 text-emerald-700" :
                                                        r.tracking_status === 'auto' ? "bg-amber-100 text-amber-700 animate-pulse" :
                                                            r.tracking_status === 'ref_set' ? "bg-blue-100 text-blue-700" :
                                                                "bg-slate-100 text-slate-400"
                                                )}>
                                                    {r.tracking_status || 'pending'}
                                                </Badge>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-start gap-2 max-w-[150px]">
                                                <ScrollText className="w-4 h-4 text-slate-300 mt-0.5 shrink-0" />
                                                <p className="text-xs text-slate-500 font-medium line-clamp-1 italic">
                                                    {r.resign_note || 'No notes'}
                                                </p>
                                            </div>
                                        </TableCell>
                                        <TableCell className="pr-8 text-right whitespace-nowrap">
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                title={r.linkedIn ? "Refresh LinkedIn profile" : "No LinkedIn URL on profile"}
                                                disabled={!r.linkedIn || !r.candidate_id || refreshingId === r.employment_record_id}
                                                onClick={() => refreshProfile(r)}
                                                className="mr-2 border-slate-200 text-slate-500 hover:text-sky-700 hover:border-sky-200 hover:bg-sky-50 rounded-xl transition-all h-8 w-8"
                                            >
                                                {refreshingId === r.employment_record_id
                                                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                    : <Linkedin className="w-3.5 h-3.5" />}
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                onClick={() => {
                                                    setSelectedRecord(r);
                                                    setIsEditDialogOpen(true);
                                                }}
                                                className="border-slate-200 text-slate-500 hover:text-indigo-600 hover:border-indigo-200 hover:bg-indigo-50 rounded-xl transition-all h-8 w-8"
                                            >
                                                <Pencil className="w-3.5 h-3.5" />
                                            </Button>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                </CardContent>
            </Card>
            <EditResignationDialog
                open={isEditDialogOpen}
                onOpenChange={setIsEditDialogOpen}
                initialData={selectedRecord}
                onSuccess={() => {
                    loadRecords();
                    setSelectedRecord(null);
                }}
            />
        </div>
    );
}

function getTopReason(records: any[]) {
    if (records.length === 0) return "N/A";
    const counts = records.reduce((acc: any, curr: any) => {
        const reason = curr.resignation_reason || "Unspecified";
        acc[reason] = (acc[reason] || 0) + 1;
        return acc;
    }, {});
    return Object.entries(counts).sort((a: any, b: any) => b[1] - a[1])[0][0];
}

function getAvgTenure(records: any[]) {
    if (records.length === 0) return "N/A";
    const tenures = records.map(r => {
        if (!r.hire_date || !r.resign_date) return 0;
        const start = new Date(r.hire_date);
        const end = new Date(r.resign_date);
        return (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24 * 365.25);
    }).filter(t => t > 0);

    if (tenures.length === 0) return "N/A";
    const avg = tenures.reduce((a, b) => a + b, 0) / tenures.length;
    return `${avg.toFixed(1)} Years`;
}

function getResignationBreakdown(records: any[]) {
    const reasons = Array.from(new Set(records.map(r => r.resignation_reason || r.resignation_reason_test || "Other")));
    return reasons.map(reason => {
        const filtered = records.filter(r => (r.resignation_reason || r.resignation_reason_test || "Other") === reason);
        const getTenure = (r: any) => {
            if (!r.hire_date || !r.resign_date) return 0;
            return (new Date(r.resign_date).getTime() - new Date(r.hire_date).getTime()) / (1000 * 60 * 60 * 24 * 365.25);
        };

        return {
            reason,
            lessThan1: filtered.filter(r => getTenure(r) < 1).length,
            oneToTwo: filtered.filter(r => getTenure(r) >= 1 && getTenure(r) < 3).length,
            threeToFive: filtered.filter(r => getTenure(r) >= 3 && getTenure(r) < 6).length,
            sixToNine: filtered.filter(r => getTenure(r) >= 6 && getTenure(r) < 10).length,
            tenPlus: filtered.filter(r => getTenure(r) >= 10).length,
            total: filtered.length
        };
    }).sort((a, b) => b.total - a.total);
}
