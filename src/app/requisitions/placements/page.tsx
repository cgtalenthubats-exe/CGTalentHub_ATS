"use client";

import React, { useEffect, useState } from "react";
import { getEmploymentRecords, markAsResigned } from "@/app/actions/employment";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow
} from "@/components/ui/table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    DialogDescription
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
    CheckCircle2,
    UserMinus,
    Search,
    Building2,
    Briefcase,
    BadgeDollarSign,
    Calendar,
    ArrowLeft,
    Filter,
    FileDown
} from "lucide-react";
import * as XLSX from "xlsx";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { EditPlacementDialog } from "@/components/edit-placement-dialog";
import { Pencil } from "lucide-react";
import { AtsBreadcrumb } from "@/components/ats-breadcrumb";
import { formatDateForDisplay, getEffectiveAge } from "@/lib/date-utils";
import Link from "next/link";
import { MonthRangePicker } from "@/components/month-range-picker";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { ActiveFilterChips } from "@/components/ui/active-filter-chips";

export default function PlacementsPage() {
    const [records, setRecords] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState("");
    const [buFilters, setBuFilters] = useState<string[]>([]);
    const [subBuFilters, setSubBuFilters] = useState<string[]>([]);
    const [hireYearFilters, setHireYearFilters] = useState<string[]>([]);
    const [fromMonth, setFromMonth] = useState("");
    const [toMonth, setToMonth] = useState("");
    const [positionFilters, setPositionFilters] = useState<string[]>([]);
    const [selectedRecord, setSelectedRecord] = useState<any>(null);
    const [isResignDialogOpen, setIsResignDialogOpen] = useState(false);
    const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
    const [isExporting, setIsExporting] = useState(false);

    // Resignation form state
    const [resignData, setResignData] = useState({
        resign_date: new Date().toISOString().split('T')[0],
        resign_note: "",
        resignation_reason: ""
    });

    const router = useRouter();

    const loadRecords = async () => {
        setLoading(true);
        const data = await getEmploymentRecords('Active');
        setRecords(data);
        setLoading(false);
    };

    useEffect(() => {
        loadRecords();
    }, []);

    // Exports ALL records (Active + Resigned), not just the filtered view. .xlsx like the other
    // recent exports; salary columns stay real numbers.
    const exportAllRecordsXLSX = async () => {
        setIsExporting(true);
        try {
            const allRecords = await getEmploymentRecords(); // no filter = Active + Resigned
            const rows = allRecords.map((r: any) => ({
                jr_id: r.jr_id || '',
                position: r.position || '',
                candidate_id: r.candidate_id || '',
                candidate_name: r.candidate_name || '',
                date_of_birth: r.date_of_birth || '',
                company: r.company_name || '',
                bu: r.bu || '',
                sub_bu: r.sub_bu || '',
                base_salary: r.base_salary ?? '',
                annual_salary: r.annual_salary ?? '',
                outsource_fee_20_percent: r.outsource_fee_20_percent ?? '',
                job_grade: r.job_grade ?? '',
                employee_id: r.employee_id || '',
                sign_date: r.sign_date || '',
                start_date: r.hire_date || '',
                hiring_status: r.hiring_status || '',
                resign_date: r.resign_date || '',
                resignation_reason: r.resignation_reason || '',
            }));
            const ws = XLSX.utils.json_to_sheet(rows);
            ws['!cols'] = [10, 34, 12, 26, 12, 28, 8, 8, 12, 12, 14, 9, 12, 12, 12, 10, 12, 24].map(wch => ({ wch }));
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "Placements");
            XLSX.writeFile(wb, `placements-all-${new Date().toISOString().slice(0, 10)}.xlsx`);
        } finally {
            setIsExporting(false);
        }
    };

    const handleResign = async () => {
        if (!selectedRecord) return;
        const res = await markAsResigned(selectedRecord.employment_record_id, resignData);
        if (res.success) {
            setIsResignDialogOpen(false);
            setSelectedRecord(null);
            setResignData({
                resign_date: new Date().toISOString().split('T')[0],
                resign_note: "",
                resignation_reason: ""
            });
            loadRecords();
        } else {
            alert("Error: " + res.error);
        }
    };

    const filteredRecords = records.filter(r => {
        const matchesSearch = r.candidate_name?.toLowerCase().includes(search.toLowerCase()) ||
            r.position?.toLowerCase().includes(search.toLowerCase()) ||
            r.jr_id?.toLowerCase().includes(search.toLowerCase()) ||
            r.bu?.toLowerCase().includes(search.toLowerCase());

        const matchesBU = buFilters.length === 0 || buFilters.includes(r.bu);
        const matchesSubBU = subBuFilters.length === 0 || subBuFilters.includes(r.sub_bu);
        const matchesHireYear = hireYearFilters.length === 0 || (r.hire_date && hireYearFilters.includes(new Date(r.hire_date).getFullYear().toString()));
        const matchesPosition = positionFilters.length === 0 || positionFilters.includes(r.position);
        const hireMon = r.hire_date ? r.hire_date.slice(0, 7) : "";
        const matchesPeriod = (!fromMonth && !toMonth) || (hireMon && (!fromMonth || hireMon >= fromMonth) && (!toMonth || hireMon <= toMonth));

        return matchesSearch && matchesBU && matchesSubBU && matchesHireYear && matchesPosition && matchesPeriod;
    });

    const uniqueBUs = Array.from(new Set(records.map(r => r.bu).filter(Boolean)));
    const uniqueSubBUs = Array.from(new Set(records.map(r => r.sub_bu).filter(Boolean)));
    const uniqueHireYears = Array.from(new Set(records.map(r => r.hire_date ? new Date(r.hire_date).getFullYear().toString() : null).filter(Boolean))).sort((a, b) => Number(b) - Number(a));
    const uniquePositions = Array.from(new Set(records.map(r => r.position).filter(Boolean)));

    const isFiltered = search !== "" || buFilters.length > 0 || subBuFilters.length > 0 || hireYearFilters.length > 0 || positionFilters.length > 0 || !!fromMonth || !!toMonth;

    return (
        <div className="mx-auto p-6 space-y-8 max-w-[95%] animate-in fade-in duration-500">
            {/* Header Area */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                    <AtsBreadcrumb
                        items={[
                            { label: 'Job Requisition Menu', href: '/requisitions' },
                            { label: 'Successful Placement Table' }
                        ]}
                    />
                    <h1 className="text-3xl font-black text-slate-900 flex items-center gap-3">
                        <div className="p-2 bg-green-100 rounded-xl">
                            <CheckCircle2 className="w-8 h-8 text-green-600" />
                        </div>
                        Successful Placement Table
                    </h1>
                    <p className="text-slate-500 font-medium">Manage active employees and track successful recruitment placements.</p>
                </div>

                <div className="flex flex-col md:flex-row gap-3 w-full md:w-auto">
                    <div className="relative w-full md:w-64">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <Input
                            placeholder="Search name, position, JR ID..."
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            className="pl-10 h-10 bg-white border-slate-200 rounded-xl shadow-sm focus:ring-primary/20 transition-all font-medium text-xs"
                        />
                    </div>
                    <Button variant="outline" className="h-10" disabled={isExporting} onClick={exportAllRecordsXLSX}>
                        <FileDown className="mr-2 h-4 w-4" /> {isExporting ? "Exporting..." : "Export Excel"}
                    </Button>
                </div>
            </div>

            {/* Filters Area */}
            <div className="flex flex-col md:flex-row gap-4 bg-white p-4 rounded-2xl shadow-sm border border-slate-100 items-center">
                <div className="flex items-center gap-2 text-slate-500 font-bold text-xs uppercase tracking-widest mr-2">
                    <Filter className="w-4 h-4" /> Filters
                </div>
                <FilterMultiSelect
                    label="Business Unit"
                    options={uniqueBUs.map(String)}
                    selected={buFilters}
                    onChange={(v) => setBuFilters(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                />
                <FilterMultiSelect
                    label="Sub BU / Dept"
                    options={uniqueSubBUs.map(String)}
                    selected={subBuFilters}
                    onChange={(v) => setSubBuFilters(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                />
                <FilterMultiSelect
                    label="Start Year"
                    options={uniqueHireYears.map(String)}
                    selected={hireYearFilters}
                    onChange={(v) => setHireYearFilters(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                />
                <FilterMultiSelect
                    label="Position"
                    options={uniquePositions.map(String)}
                    selected={positionFilters}
                    onChange={(v) => setPositionFilters(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])}
                />
                <MonthRangePicker
                    fromMonth={fromMonth}
                    toMonth={toMonth}
                    onFromChange={setFromMonth}
                    onToChange={setToMonth}
                />
            </div>

            <ActiveFilterChips groups={[
                { label: "Business Unit", values: buFilters, onRemove: v => setBuFilters(prev => prev.filter(x => x !== v)) },
                { label: "Sub BU", values: subBuFilters, onRemove: v => setSubBuFilters(prev => prev.filter(x => x !== v)) },
                { label: "Start Year", values: hireYearFilters, onRemove: v => setHireYearFilters(prev => prev.filter(x => x !== v)) },
                { label: "Position", values: positionFilters, onRemove: v => setPositionFilters(prev => prev.filter(x => x !== v)) },
            ]} />

            {/* Stats Summary */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card className="border-none shadow-xl shadow-slate-200/50 bg-gradient-to-br from-green-500 to-emerald-600 text-white rounded-[2rem] overflow-hidden">
                    <CardContent className="p-8 flex items-center justify-between">
                        <div>
                            <p className="text-green-100 text-xs font-black uppercase tracking-widest mb-1">
                                {isFiltered ? "Filtered Placements" : "Total Placements"}
                            </p>
                            <h3 className="text-4xl font-black">
                                {isFiltered ? `${filteredRecords.length} / ${records.length}` : records.length}
                            </h3>
                        </div>
                        <CheckCircle2 className="w-16 h-16 text-white/20 -rotate-12" />
                    </CardContent>
                </Card>
                {/* Visual Placeholder for design balance */}
                <div className="hidden md:block col-span-2 bg-[#f8fafc] rounded-[2rem] border-2 border-dashed border-slate-200" />
            </div>

            {/* Table Area */}
            <Card className="border-none shadow-2xl shadow-slate-200/50 rounded-[2.5rem] overflow-hidden bg-white">
                <CardContent className="p-0">
                    <div className="overflow-x-auto">
                        <Table className="min-w-[1280px]">
                            <TableHeader className="bg-slate-50/50">
                                <TableRow className="hover:bg-transparent border-slate-100">
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6 pl-8">JR ID & Position</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Candidate Name</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6 whitespace-nowrap">DOB | Age</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Business Unit</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Salary Info</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Fee (20%)</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Job Grade</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Emp. ID</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Sign Date</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Start Date</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6">Status</TableHead>
                                    <TableHead className="font-black text-slate-600 uppercase text-[10px] tracking-widest py-6 pr-8 text-right">Action</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {loading ? (
                                    <TableRow><TableCell colSpan={12} className="h-64 text-center text-slate-400 font-bold uppercase tracking-widest">Loading Records...</TableCell></TableRow>
                                ) : filteredRecords.length === 0 ? (
                                    <TableRow><TableCell colSpan={12} className="h-64 text-center text-slate-400 font-bold uppercase tracking-widest">No active placements found</TableCell></TableRow>
                                ) : filteredRecords.map((r) => (
                                    <TableRow key={r.employment_record_id} className="group hover:bg-slate-50/50 transition-colors border-slate-100">
                                        <TableCell className="py-5 pl-8">
                                            <div className="flex flex-col">
                                                <span className="text-xs font-black text-primary mb-0.5">{r.jr_id}</span>
                                                <span className="font-bold text-slate-700">{r.position}</span>
                                                {r.company_name && <span className="text-[10px] font-medium text-slate-400">{r.company_name}</span>}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-3">
                                                <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 font-bold text-xs ring-2 ring-white shadow-sm flex-shrink-0">
                                                    {r.candidate_name?.charAt(0)}
                                                </div>
                                                <div className="flex flex-col">
                                                    <span className="font-bold text-slate-800">{r.candidate_name}</span>
                                                    {r.candidate_id && (
                                                        <Link href={`/candidates/${r.candidate_id}`} target="_blank" rel="noopener noreferrer" className="text-xs font-mono font-bold text-black hover:text-black hover:underline">
                                                            {r.candidate_id}
                                                        </Link>
                                                    )}
                                                </div>
                                            </div>
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            <div className="flex flex-col">
                                                <span className="text-xs font-bold text-slate-700">
                                                    {formatDateForDisplay(r.date_of_birth)}
                                                </span>
                                                <span className="text-xs font-bold text-black">
                                                    {r.date_of_birth ? `${getEffectiveAge(r.date_of_birth, null)} yrs` : ''}
                                                </span>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-2 text-slate-600 font-medium">
                                                <Building2 className="w-3.5 h-3.5 text-slate-400" />
                                                {r.bu} <span className="text-slate-300">/</span> {r.sub_bu}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex flex-col">
                                                <span className="text-xs font-bold text-slate-500 flex items-center gap-1">
                                                    <BadgeDollarSign className="w-3 h-3" /> Base: ฿{r.base_salary?.toLocaleString()}
                                                </span>
                                                <span className="font-bold text-slate-800 text-[10px]">Annual: ฿{r.annual_salary?.toLocaleString()}</span>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <span className="font-bold text-slate-700">฿{r.outsource_fee_20_percent?.toLocaleString()}</span>
                                        </TableCell>
                                        <TableCell>
                                            <span className="font-bold text-slate-700">{r.job_grade || "-"}</span>
                                        </TableCell>
                                        <TableCell>
                                            <span className="font-mono text-xs font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded">{r.employee_id || "-"}</span>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-2 text-slate-600 font-bold text-xs whitespace-nowrap">
                                                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                                                {formatDateForDisplay(r.sign_date)}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-2 text-slate-600 font-bold text-xs whitespace-nowrap">
                                                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                                                {formatDateForDisplay(r.hire_date)}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <Badge className="bg-green-100 text-green-700 hover:bg-green-200 border-none px-3 py-1 rounded-lg font-bold text-[10px] uppercase">
                                                Active
                                            </Badge>
                                        </TableCell>
                                        <TableCell className="pr-8 text-right">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => {
                                                    setSelectedRecord(r);
                                                    setIsResignDialogOpen(true);
                                                }}
                                                className="border-red-100 text-red-600 hover:bg-red-50 hover:text-red-700 hover:border-red-200 rounded-xl font-bold text-[11px] uppercase transition-all"
                                            >
                                                <UserMinus className="w-3.5 h-3.5 mr-2" /> Mark Resigned
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                onClick={() => {
                                                    setSelectedRecord(r);
                                                    setIsEditDialogOpen(true);
                                                }}
                                                className="ml-2 border-slate-200 text-slate-500 hover:text-indigo-600 hover:border-indigo-200 hover:bg-indigo-50 rounded-xl transition-all"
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

            {/* Resignation Dialog */}
            <Dialog open={isResignDialogOpen} onOpenChange={setIsResignDialogOpen}>
                <DialogContent className="sm:max-w-[425px] rounded-[2rem] border-none shadow-2xl">
                    <DialogHeader>
                        <DialogTitle className="text-2xl font-black text-slate-900">Confirm Resignation</DialogTitle>
                        <DialogDescription className="font-medium text-slate-500">
                            You are marking <b>{selectedRecord?.candidate_name}</b> as resigned. This action will move the record to the Resignation Table.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-6 py-4">
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Resignation Date</Label>
                            <Input
                                type="date"
                                value={resignData.resign_date}
                                onChange={(e) => setResignData({ ...resignData, resign_date: e.target.value })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200 transition-all focus:ring-primary/20"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Resignation Reason</Label>
                            <Input
                                placeholder="e.g. Career Growth, Personal Reason"
                                value={resignData.resignation_reason}
                                onChange={(e) => setResignData({ ...resignData, resignation_reason: e.target.value })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200 transition-all focus:ring-primary/20"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Note</Label>
                            <Textarea
                                placeholder="Additional details..."
                                value={resignData.resign_note}
                                onChange={(e) => setResignData({ ...resignData, resign_note: e.target.value })}
                                className="min-h-[100px] rounded-xl bg-slate-50 border-slate-200 transition-all focus:ring-primary/20"
                            />
                        </div>
                    </div>
                    <DialogFooter className="gap-2">
                        <Button variant="ghost" onClick={() => setIsResignDialogOpen(false)} className="rounded-xl font-bold uppercase text-[11px] tracking-widest">Cancel</Button>
                        <Button onClick={handleResign} className="bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold uppercase text-[11px] tracking-widest px-8 shadow-lg shadow-red-500/20">Confirm Resignation</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Edit Dialog */}
            <EditPlacementDialog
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
