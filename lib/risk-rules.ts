// Fraud rules v1: the pure decision logic, with no I/O, so it can be unit-tested
// (tests/risk-rules.test.ts). Thresholds are in FCFA and meant to be tuned
// with real data; later they become per-country settings.

export const RISK_LIMITS = {
    velocityWindowMinutes: 60,
    maxTransfersPerWindow: 5,
    maxAmountPerWindow: 500_000,
    largeAmountFloor: 200_000,
    largeAmountMultiple: 5,
    newDeviceHours: 24,
    newDeviceAmount: 50_000,
    newRecipientAmount: 100_000,
    muleWindowHours: 24,
    muleDistinctSenders: 3,
    muleDrainShare: 0.8,
    failedMfaWindowMinutes: 60,
    maxFailedMfa: 5,
};

export type RiskDecision = "allow" | "step_up" | "hold" | "freeze" | "block";

export type RiskReason = { code: string; message: string; weight: number; decision: RiskDecision };



const SEVERITY: RiskDecision[] = ["allow", "step_up", "hold", "freeze", "block"];
const worst = (a: RiskDecision, b: RiskDecision) => (SEVERITY.indexOf(a) >= SEVERITY.indexOf(b) ? a : b);

/** Pure rule logic, separated from data loading so it can be unit-tested. */
export function evaluateRules(input: {
    amount: number;
    balance: number;
    recentOutCount: number;
    recentOutTotal: number;
    avgOutLast30Days: number | null;
    outCountLast30Days: number;
    device: { ageHours: number; trusted: boolean; revoked: boolean } | null;
    sentToRecipientBefore: boolean;
    distinctInboundSenders24h: number;
    failedMfaRecent: number;
}): { decision: RiskDecision; score: number; reasons: RiskReason[] } {
    const L = RISK_LIMITS;
    const reasons: RiskReason[] = [];
    const fmt = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} FCFA`;

    if (input.failedMfaRecent >= L.maxFailedMfa) {
        reasons.push({ code: "failed_mfa", weight: 80, decision: "block",
            message: `${input.failedMfaRecent} wrong two-step codes in the last hour` });
    }
    if (input.recentOutCount + 1 > L.maxTransfersPerWindow) {
        reasons.push({ code: "velocity_count", weight: 40, decision: "hold",
            message: `More than ${L.maxTransfersPerWindow} transfers in ${L.velocityWindowMinutes} minutes` });
    }
    if (input.recentOutTotal + input.amount > L.maxAmountPerWindow) {
        reasons.push({ code: "velocity_amount", weight: 40, decision: "hold",
            message: `More than ${fmt(L.maxAmountPerWindow)} sent in ${L.velocityWindowMinutes} minutes` });
    }
    const largeThreshold = input.outCountLast30Days >= 3 && input.avgOutLast30Days
        ? Math.max(L.largeAmountFloor, input.avgOutLast30Days * L.largeAmountMultiple)
        : L.largeAmountFloor;
    if (input.amount > largeThreshold) {
        reasons.push({ code: "large_amount", weight: 35, decision: "hold",
            message: `${fmt(input.amount)} is much more than usual for this account` });
    }
    if (input.device && !input.device.trusted && input.device.ageHours < L.newDeviceHours && input.amount > L.newDeviceAmount) {
        reasons.push({ code: "new_device", weight: 35, decision: "hold",
            message: `A large transfer from a device first used ${Math.max(1, Math.round(input.device.ageHours))} hour(s) ago` });
    }
    if (input.device?.revoked) {
        reasons.push({ code: "revoked_device", weight: 70, decision: "block",
            message: "This device was removed from the account" });
    }
    if (!input.sentToRecipientBefore && input.amount > L.newRecipientAmount) {
        reasons.push({ code: "new_recipient", weight: 15, decision: "step_up",
            message: `First transfer to this recipient, over ${fmt(L.newRecipientAmount)}` });
    }
    if (input.distinctInboundSenders24h >= L.muleDistinctSenders && input.balance > 0 &&
        input.amount >= input.balance * L.muleDrainShare) {
        reasons.push({ code: "mule_pattern", weight: 70, decision: "freeze",
            message: `Money from ${input.distinctInboundSenders24h} different senders today, then most of it sent out at once` });
    }

    const score = Math.min(100, reasons.reduce((s, r) => s + r.weight, 0));
    let decision: RiskDecision = reasons.reduce<RiskDecision>((d, r) => worst(d, r.decision), "allow");
    // Several smaller signals together are treated like one strong one.
    if (decision === "step_up" && score >= 50) decision = "hold";
    return { decision, score, reasons };
}

