"use client";

import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { updateEmploymentRecord, updateCandidateDOB } from "@/app/actions/employment";
import { toast } from "@/lib/notifications";
import { formatNumberInput, stripNumberFormat } from "@/lib/number-input";
import { CompanyPicker, type PickedCompany } from "@/components/company-picker";
import { CheckCircle2, Calculator, Loader2, Save, CalendarIcon } from "lucide-react";

interface EditPlacementDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initialData: any;
    onSuccess: () => void;
}

export function EditPlacementDialog({
    open,
    onOpenChange,
    initialData,
    onSuccess
}: EditPlacementDialogProps) {
    const [loading, setLoading] = useState(false);
    const [company, setCompany] = useState<PickedCompany>(null);
    const [formData, setFormData] = useState({
        hire_date: "", // Start Date
        sign_date: "",
        base_salary: "",
        hiring_manager: "",
        employee_id: "",
        job_grade: "",
        note: "",
        position: "",
        bu: "",
        sub_bu: "",
        date_of_birth: ""
    });

    useEffect(() => {
        if (open && initialData) {
            setCompany(initialData.company_id ? { id: initialData.company_id, name: initialData.company_name || `Company #${initialData.company_id}` } : null);
            setFormData({
                hire_date: initialData.hire_date || "",
                sign_date: initialData.sign_date || "",
                base_salary: initialData.base_salary ? initialData.base_salary.toString() : "",
                hiring_manager: initialData.hiring_manager || "",
                employee_id: initialData.employee_id || "",
                job_grade: initialData.job_grade ? initialData.job_grade.toString() : "",
                note: initialData.note || "",
                position: initialData.position || "",
                bu: initialData.bu || "",
                sub_bu: initialData.sub_bu || "",
                date_of_birth: initialData.date_of_birth || ""
            });
        }
    }, [open, initialData]);

    const baseSalary = parseFloat(formData.base_salary) || 0;
    const annualSalary = baseSalary * 12;
    const outsourceFee = annualSalary * 0.20;

    const handleSubmit = async () => {
        setLoading(true);
        if (!initialData?.employment_record_id) {
            toast.error("Error: Missing Record ID");
            setLoading(false);
            return;
        }

        const recordRes = await updateEmploymentRecord(initialData.employment_record_id, {
            hire_date: formData.hire_date || null,
            sign_date: formData.sign_date || null,
            company_id: company?.id ?? null,
            base_salary: baseSalary || null,
            job_grade: formData.job_grade || null,
            employee_id: formData.employee_id || null,
            hiring_manager: formData.hiring_manager || null,
            note: formData.note || null,
            position: formData.position || null,
            bu: formData.bu || null,
            sub_bu: formData.sub_bu || null
        });

        // Update Candidate DOB if candidate_id is present
        let dobRes: { success: boolean; error?: string } = { success: true, error: "" };
        if (initialData.candidate_id) {
            dobRes = await updateCandidateDOB(initialData.candidate_id, formData.date_of_birth || null);
        }

        if (recordRes.success && dobRes.success) {
            toast.success("Placement details updated successfully!");
            onSuccess();
            onOpenChange(false);
        } else {
            toast.error("Failed to update: " + (recordRes.error || dobRes.error));
        }
        setLoading(false);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[600px] rounded-[2rem] border-none shadow-2xl overflow-hidden p-0">
                <div className="bg-slate-900 p-6 text-white text-center">
                    <div className="w-16 h-16 bg-white/10 rounded-full flex items-center justify-center mx-auto mb-4 backdrop-blur-sm">
                        <Save className="w-8 h-8 text-white" />
                    </div>
                    <DialogTitle className="text-2xl font-black mb-1">Edit Placement Details</DialogTitle>
                    <DialogDescription className="text-slate-400 font-medium">
                        Update employment information for <b>{initialData?.candidate_name}</b>.
                    </DialogDescription>
                </div>

                <div className="p-6 grid gap-6">
                    {/* Position & BU Info */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Position</Label>
                            <Input
                                value={formData.position}
                                onChange={(e) => setFormData({ ...formData, position: e.target.value })}
                                className="h-10 rounded-xl bg-slate-50 border-slate-200 text-xs font-bold"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Business Unit</Label>
                            <Input
                                value={formData.bu}
                                onChange={(e) => setFormData({ ...formData, bu: e.target.value })}
                                className="h-10 rounded-xl bg-slate-50 border-slate-200 text-xs font-medium"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Sub BU / Dept</Label>
                            <Input
                                value={formData.sub_bu}
                                onChange={(e) => setFormData({ ...formData, sub_bu: e.target.value })}
                                className="h-10 rounded-xl bg-slate-50 border-slate-200 text-xs font-medium"
                            />
                        </div>
                    </div>

                    <div className="space-y-2">
                        <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Company (joined)</Label>
                        <CompanyPicker value={company} onChange={setCompany} placeholder="Search company in company_master..." />
                        <p className="text-[11px] text-slate-400">
                            Company, Position and Start Date here also update the candidate's experience row created for this placement.
                        </p>
                    </div>

                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Sign Date</Label>
                            <Input
                                type="date"
                                value={formData.sign_date}
                                onChange={(e) => setFormData({ ...formData, sign_date: e.target.value })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Start Date</Label>
                            <Input
                                type="date"
                                value={formData.hire_date}
                                onChange={(e) => setFormData({ ...formData, hire_date: e.target.value })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500 flex items-center gap-1"><CalendarIcon className="w-3.5 h-3.5" /> Date of Birth</Label>
                            <Input
                                type="date"
                                value={formData.date_of_birth}
                                onChange={(e) => setFormData({ ...formData, date_of_birth: e.target.value })}
                                className="h-11 rounded-xl bg-indigo-50/50 border-indigo-100 text-indigo-900 focus:ring-indigo-500/20"
                            />
                        </div>
                        <div className="space-y-2 col-span-2 lg:col-span-1">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Base Salary (THB)</Label>
                            <Input
                                type="text"
                                inputMode="decimal"
                                placeholder="Optional"
                                value={formatNumberInput(formData.base_salary)}
                                onChange={(e) => setFormData({ ...formData, base_salary: stripNumberFormat(e.target.value) })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200 font-bold text-slate-900"
                            />
                        </div>
                    </div>

                    {/* Calculations Preview */}
                    <div className="bg-slate-50 rounded-xl p-4 border border-slate-100 flex gap-6 items-center">
                        <div className="p-3 bg-white rounded-lg shadow-sm">
                            <Calculator className="w-6 h-6 text-indigo-500" />
                        </div>
                        <div className="flex-1 grid grid-cols-2 gap-4">
                            <div>
                                <p className="text-[10px] font-black uppercase text-slate-400">Annual Salary (x12)</p>
                                <p className="text-lg font-black text-slate-700">฿{annualSalary.toLocaleString()}</p>
                            </div>
                            <div>
                                <p className="text-[10px] font-black uppercase text-slate-400">Outsource Fee (20%)</p>
                                <p className="text-lg font-black text-slate-700">฿{outsourceFee.toLocaleString()}</p>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-3 gap-4">
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Job Grade</Label>
                            <Input
                                placeholder="e.g. 10"
                                type="number"
                                value={formData.job_grade}
                                onChange={(e) => setFormData({ ...formData, job_grade: e.target.value })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Employee ID</Label>
                            <Input
                                placeholder="Optional"
                                value={formData.employee_id}
                                onChange={(e) => setFormData({ ...formData, employee_id: e.target.value })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Hiring Manager</Label>
                            <Input
                                placeholder="Optional"
                                value={formData.hiring_manager}
                                onChange={(e) => setFormData({ ...formData, hiring_manager: e.target.value })}
                                className="h-11 rounded-xl bg-slate-50 border-slate-200"
                            />
                        </div>
                    </div>

                    <div className="space-y-2">
                        <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Note</Label>
                        <Textarea
                            placeholder="Additional details..."
                            value={formData.note}
                            onChange={(e) => setFormData({ ...formData, note: e.target.value })}
                            className="min-h-[80px] rounded-xl bg-slate-50 border-slate-200"
                        />
                    </div>

                    <div className="flex gap-3 pt-2">
                        <Button
                            variant="ghost"
                            onClick={() => onOpenChange(false)}
                            className="flex-1 rounded-xl font-bold uppercase text-xs tracking-widest h-12"
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={handleSubmit}
                            disabled={loading}
                            className="flex-[2] bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold uppercase text-xs tracking-widest h-12 shadow-lg shadow-slate-900/20"
                        >
                            {loading ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Save className="w-4 h-4 mr-2" />}
                            Update Placement
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
