// Money-style text inputs: show "1,234,567" while typing, keep the raw digits in state.
// (A type="number" input can't display thousands separators.)

/** Raw digits (and one decimal point) from whatever the user typed/pasted. */
export function stripNumberFormat(input: string): string {
    const cleaned = input.replace(/[^\d.]/g, "");
    const [intPart, ...rest] = cleaned.split(".");
    return rest.length ? `${intPart}.${rest.join("")}` : intPart;
}

/** "1234567" -> "1,234,567" (decimal part, if any, is kept as typed). */
export function formatNumberInput(raw: string): string {
    if (!raw) return "";
    const [intPart, decPart] = raw.split(".");
    const grouped = intPart ? Number(intPart).toLocaleString("en-US") : "";
    return decPart !== undefined ? `${grouped || "0"}.${decPart}` : grouped;
}
