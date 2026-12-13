// Currencies the ledger supports, mirrored from the `currencies` table
// (migration 6). Amounts are always stored as integers in minor units:
// XAF and XOF have none, so 1 = 1 FCFA; NGN has 2, so 1 = 1 kobo.

export const CURRENCIES = {
    XAF: { name: "Franc CFA (CEMAC)", minorUnits: 0 },
    XOF: { name: "Franc CFA (UEMOA)", minorUnits: 0 },
    NGN: { name: "Nigerian naira", minorUnits: 2 },
    GHS: { name: "Ghanaian cedi", minorUnits: 2 },
    KES: { name: "Kenyan shilling", minorUnits: 2 },
    ZAR: { name: "South African rand", minorUnits: 2 },
    EUR: { name: "Euro", minorUnits: 2 },
    USD: { name: "US dollar", minorUnits: 2 },
    JMD: { name: "Jamaican dollar", minorUnits: 2 },
    BBD: { name: "Barbados dollar", minorUnits: 2 },
    TTD: { name: "Trinidad and Tobago dollar", minorUnits: 2 },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export function isCurrency(code: string): code is CurrencyCode {
    return Object.prototype.hasOwnProperty.call(CURRENCIES, code);
}

export function minorUnits(code: string): number {
    if (!isCurrency(code)) throw new Error(`Unsupported currency ${code}`);
    return CURRENCIES[code].minorUnits;
}

/** 150050 NGN minor units -> "1500.50"; 5000 XAF -> "5000". No floating point. */
export function minorToDecimalString(amountMinor: number | bigint, code: string): string {
    const units = minorUnits(code);
    const value = BigInt(amountMinor);
    const negative = value < BigInt(0);
    const abs = negative ? -value : value;
    const digits = abs.toString();
    if (units === 0) return (negative ? "-" : "") + digits;
    const padded = digits.padStart(units + 1, "0");
    const whole = padded.slice(0, -units);
    const fraction = padded.slice(-units);
    return `${negative ? "-" : ""}${whole}.${fraction}`;
}

/** "1500.5" NGN -> 150050. Rejects more decimals than the currency has. */
export function decimalStringToMinor(input: string, code: string): number {
    const units = minorUnits(code);
    const match = /^(\d+)(?:[.,](\d+))?$/.exec(input.trim());
    if (!match) throw new Error("Not a valid amount");
    const fraction = match[2] ?? "";
    if (fraction.length > units) throw new Error(`${code} allows ${units} decimal places`);
    const minor = Number(match[1] + fraction.padEnd(units, "0"));
    if (!Number.isSafeInteger(minor)) throw new Error("Amount too large");
    return minor;
}
