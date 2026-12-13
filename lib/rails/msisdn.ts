// Cameroon phone numbers: +237 followed by 9 digits; mobile numbers start
// with 6. The operator guess is only a hint for the UI (numbers can be
// ported), never a check on where money goes.

export function normalizeCameroonMsisdn(input: string): string | null {
    const digits = input.replace(/[\s().-]/g, "").replace(/^00/, "+");
    const local = digits.startsWith("+237") ? digits.slice(4) : digits.startsWith("237") && digits.length === 12 ? digits.slice(3) : digits;
    if (!/^6\d{8}$/.test(local)) return null;
    return `+237${local}`;
}

export function guessCameroonOperator(msisdn: string): "mtn_cm" | "orange_cm" | null {
    const n = normalizeCameroonMsisdn(msisdn);
    if (!n) return null;
    const p2 = n.slice(4, 6);
    const p3 = Number(n.slice(4, 7));
    if (p2 === "67" || (p3 >= 650 && p3 <= 654) || (p3 >= 680 && p3 <= 684)) return "mtn_cm";
    if (p2 === "69" || (p3 >= 655 && p3 <= 659) || (p3 >= 685 && p3 <= 689)) return "orange_cm";
    return null;
}
