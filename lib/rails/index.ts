// The rail registry: builds each adapter from environment variables. Server
// only (it reads secrets). See README "Payment rails" for the variables.
import { createMtnMomoRail, type MomoProductConfig } from "./mtn-momo.ts";
import { createOrangeMoneyRail } from "./orange-money.ts";
import { createSandboxRail } from "./sandbox.ts";
import { createUnavailableRail } from "./unavailable.ts";
import type { RailAdapter, RailProvider } from "./types.ts";

export type { RailAdapter, RailProvider, RailResult, RailDirection } from "./types.ts";
export { RailError } from "./types.ts";

const env = (name: string) => process.env[name]?.trim() || "";

function momoProduct(prefix: string): MomoProductConfig | undefined {
    const subscriptionKey = env(`${prefix}_SUBSCRIPTION_KEY`);
    const apiUser = env(`${prefix}_API_USER`);
    const apiKey = env(`${prefix}_API_KEY`);
    return subscriptionKey && apiUser && apiKey ? { subscriptionKey, apiUser, apiKey } : undefined;
}

let registry: Record<RailProvider, RailAdapter> | null = null;

function build(): Record<RailProvider, RailAdapter> {
    const momoEnv = env("MTN_MOMO_TARGET_ENV") || "sandbox";
    return {
        sandbox: createSandboxRail(env("SANDBOX_MODE") === "true"),
        mtn_cm: createMtnMomoRail({
            baseUrl: env("MTN_MOMO_BASE_URL"),
            targetEnvironment: momoEnv,
            currency: env("MTN_MOMO_CURRENCY") || (momoEnv === "sandbox" ? "EUR" : "XAF"),
            collection: momoProduct("MTN_MOMO_COLLECTION"),
            disbursement: momoProduct("MTN_MOMO_DISBURSEMENT"),
        }),
        orange_cm: createOrangeMoneyRail({
            baseUrl: env("ORANGE_MONEY_BASE_URL") || "https://api.orange.com",
            authHeader: env("ORANGE_MONEY_AUTH_HEADER"),
            merchantKey: env("ORANGE_MONEY_MERCHANT_KEY"),
            currency: env("ORANGE_MONEY_CURRENCY") || "XAF",
        }),
        gimacpay: createUnavailableRail("gimacpay", "GIMACPAY", "Needs the partner bank's GIMAC connection", ["XAF"]),
        papss: createUnavailableRail("papss", "PAPSS (pan-African)", "Needs a PAPSS participant bank", ["XAF", "XOF", "NGN", "GHS", "KES"]),
    };
}

export function getRail(provider: string): RailAdapter | null {
    registry ??= build();
    return (registry as Record<string, RailAdapter>)[provider] ?? null;
}

export function listRails(): RailAdapter[] {
    registry ??= build();
    return Object.values(registry);
}

export function railReady(rail: RailAdapter): boolean {
    return rail.missingConfig().length === 0;
}
