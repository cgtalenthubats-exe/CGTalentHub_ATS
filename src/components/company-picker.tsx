"use client";

import React, { useEffect, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { searchCompanies } from "@/app/actions/candidate";

export type PickedCompany = { id: number; name: string } | null;

// Single-company picker over company_master (same search the experience form uses).
export function CompanyPicker({
    value,
    onChange,
    placeholder = "Search company...",
}: {
    value: PickedCompany;
    onChange: (c: PickedCompany) => void;
    placeholder?: string;
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<{ id: number; name: string; industry?: string | null; group?: string | null }[]>([]);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!open || query.trim().length < 2) { setResults([]); return; }
        setLoading(true);
        const t = setTimeout(async () => {
            try { setResults(await searchCompanies(query.trim())); } finally { setLoading(false); }
        }, 250);
        return () => clearTimeout(t);
    }, [query, open]);

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <div className="flex gap-2">
                <PopoverTrigger asChild>
                    <Button variant="outline" role="combobox" className="h-11 flex-1 justify-between rounded-xl bg-slate-50 border-slate-200 font-normal text-left">
                        <span className={cn("truncate", !value && "text-slate-400")}>{value?.name || placeholder}</span>
                        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                </PopoverTrigger>
                {value && (
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 rounded-xl text-slate-400" title="Clear company" onClick={() => onChange(null)}>
                        <X className="h-4 w-4" />
                    </Button>
                )}
            </div>
            <PopoverContent className="p-0 w-[340px]" align="start">
                <Command shouldFilter={false}>
                    <CommandInput placeholder="Type 2+ letters..." value={query} onValueChange={setQuery} />
                    <CommandList>
                        <CommandEmpty className="px-3 py-2 text-xs text-muted-foreground">
                            {loading ? "Searching..." : query.trim().length < 2 ? "Type to search company_master" : "No company found"}
                        </CommandEmpty>
                        <CommandGroup>
                            {results.map(c => (
                                <CommandItem
                                    key={c.id}
                                    value={String(c.id)}
                                    onSelect={() => { onChange({ id: c.id, name: c.name }); setOpen(false); setQuery(""); }}
                                >
                                    <Check className={cn("mr-2 h-4 w-4", value?.id === c.id ? "opacity-100" : "opacity-0")} />
                                    <div className="flex flex-col min-w-0">
                                        <span className="truncate">{c.name}</span>
                                        {(c.industry || c.group) && <span className="truncate text-[10px] text-muted-foreground">{[c.industry, c.group].filter(Boolean).join(" · ")}</span>}
                                    </div>
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    );
}
