"use client";

import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { confirmPlacement } from "@/app/actions/placement";
import { toast } from "@/lib/notifications";
import { formatNumberInput, stripNumberFormat } from "@/lib/number-input";
import { CompanyPicker, type PickedCompany } from "@/components/company-picker";
import { CheckCircle2, Calculator, Loader2 } from "lucide-react";

interface ConfirmPlacementDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    jrCandidateId: string;
    candidateName: string;
    position: string;
    bu: string;
    subBu: string;
    onSuccess: () => void;
}

export function ConfirmPlacementDialog({
    open,
    onOpenChange,
    jrCandidateId,
    candidateName,
    position,
    bu,
    subBu,
    onSuccess
}: ConfirmPlacementDialogProps) {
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
        // New Editable Fields
        position: position,
        bu: bu,
        sub_bu: subBu
    });

    // Update state when props change (in case of re-open with different candidate/context)
    useEffect(() => {
        if (open) {
            setCompany(null);
            setFormData(prev => ({
                ...prev,
                position,
                bu,
                sub_bu: subBu,
                hire_date: "", // Reset optional fields or keep pre-filled? User said "put it in later", so empty default is fine.
                // Sign Date = day the status becomes Successful Placement -> default to today (editable)
                sign_date: new Date().toLocaleDateString('en-CA'),
                base_salary: ""
            }));
        }
    }, [open, position, bu, subBu]);

    const baseSalary = parseFloat(formData.base_salary) || 0;
    const annualSalary = baseSalary * 12;
    const outsourceFee = annualSalary * 0.20;

    const handleSubmit = async () => {
        // Validation: No longer strict on hire_date and base_salary

        setLoading(true);
        const res = await confirmPlacement({
            jr_candidate_id: jrCandidateId,
            hire_date: formData.hire_date || null, // Allow null
            sign_date: formData.sign_date || null,
            company_id: company?.id ?? null,
            base_salary: baseSalary, // 0 if empty
            job_grade: formData.job_grade,
            employee_id: formData.employee_id,
            hiring_manager: formData.hiring_manager,
            note: formData.note,
            // Pass the editable fields
            position: formData.position,
            bu: formData.bu,
            sub_bu: formData.sub_bu
        });

        if (res.success) {
            toast.success(`Successfully hired ${candidateName}!`);
            // The placement is saved either way; tell the recruiter what happened to the candidate's profile.
            const ps = res.profileSync;
            if (ps && !ps.ok) toast.error("Placement saved, but updating the candidate profile failed: " + ps.error);
            else if (ps?.skipped) toast.info(`Candidate profile: ${ps.skipped}. Set the company and Start Date in Edit Placement to add the experience.`);
            else if (ps?.actions?.length) toast.success("Candidate profile updated (experience + Internal tag).");
            onSuccess();
            onOpenChange(false);
        } else {
            toast.error("Failed to confirm placement: " + res.error);
        }
        setLoading(false);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[600px] rounded-[2rem] border-none shadow-2xl overflow-hidden p-0">
                <div className="bg-gradient-to-r from-green-500 to-emerald-600 p-6 text-white text-center">
                    <div className="w-16 h-16 bg-white/20 rounded-full flex items-center justify-center mx-auto mb-4 backdrop-blur-sm">
                        <CheckCircle2 className="w-8 h-8 text-white" />
                    </div>
                    <DialogTitle className="text-2xl font-black mb-1">Confirm Placement</DialogTitle>
                    <DialogDescription className="text-green-100 font-medium">
                        You are marking <b>{candidateName}</b> as hired for <b>{position}</b>.
                    </DialogDescription>
                </div>

                <div className="p-6 grid gap-6">
                    {/* Position & BU Info (Editable) */}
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
                            With Company + Start Date, the candidate's experience is added automatically (previous job closed at this Start Date) and tagged Internal Candidate.
                        </p>
                    </div>

                    <div className="grid grid-cols-3 gap-4">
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
                            className="flex-[2] bg-green-600 hover:bg-green-700 text-white rounded-xl font-bold uppercase text-xs tracking-widest h-12 shadow-lg shadow-green-500/20"
                        >
                            {loading ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <CheckCircle2 className="w-4 h-4 mr-2" />}
                            Confirm Placement
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
