// Fraud rules v1. Every outgoing transfer is scored here before any money
// moves. Server only. Thresholds are in FCFA and meant to be tuned with real
// data; later they become per-country settings and a learned model is added
// on top (roadmap Phase 3 and 4).
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { createAdminClient } from "../supabase/server";
import { evaluateRules, RISK_LIMITS, type RiskDecision, type RiskReason } from "../risk-rules";

export type { RiskDecision, RiskReason };

export type RiskResult = { decision: RiskDecision; score: number; reasons: RiskReason[]; deviceId: string | null };

async function currentDevice(userId: string) {
    const raw = (await cookies()).get("bb_device")?.value;
    if (!raw) return null;
    const hash = createHash("sha256").update(raw).digest("hex");
    const { data } = await createAdminClient()
        .from("devices")
        .select("id, first_seen_at, trusted, revoked_at")
        .eq("user_id", userId)
        .eq("fingerprint_hash", hash)
        .maybeSingle();
    return data;
}

/** Loads what the rules need and evaluates an outgoing transfer. */
export async function assessTransfer(args: {
    userId: string;
    fromAccountId: string;
    /** The receiving account in this platform, or null for a payout to a wallet. */
    toAccountId: string | null;
    /** The wallet number for a payout, used to tell if the recipient is new. */
    counterparty?: string;
    amount: number;
    balance: number;
}): Promise<RiskResult> {
    const db = createAdminClient();
    const L = RISK_LIMITS;
    const now = Date.now();
    const windowStart = new Date(now - L.velocityWindowMinutes * 60_000).toISOString();
    const monthStart = new Date(now - 30 * 24 * 3_600_000).toISOString();
    const dayStart = new Date(now - L.muleWindowHours * 3_600_000).toISOString();
    const mfaStart = new Date(now - L.failedMfaWindowMinutes * 60_000).toISOString();

    const [recent, month, previousToRecipient, inbound, failedMfa, device] = await Promise.all([
        db.from("transfers").select("amount_minor").eq("from_account_id", args.fromAccountId)
            .in("status", ["completed", "held", "pending"]).gte("created_at", windowStart),
        db.from("transfers").select("amount_minor").eq("from_account_id", args.fromAccountId)
            .eq("status", "completed").gte("created_at", monthStart),
        args.toAccountId
            ? db.from("transfers").select("id", { count: "exact", head: true }).eq("from_account_id", args.fromAccountId)
                .eq("to_account_id", args.toAccountId).eq("status", "completed")
            : db.from("rail_operations").select("id", { count: "exact", head: true }).eq("account_id", args.fromAccountId)
                .eq("direction", "payout").eq("counterparty", args.counterparty ?? "").eq("status", "succeeded"),
        db.from("transfers").select("from_account_id").eq("to_account_id", args.fromAccountId)
            .eq("status", "completed").not("from_account_id", "is", null).gte("created_at", dayStart),
        db.from("audit_log").select("id", { count: "exact", head: true }).eq("actor_id", args.userId)
            .eq("action", "mfa.verify_failed").gte("created_at", mfaStart),
        currentDevice(args.userId),
    ]);

    const monthAmounts = (month.data ?? []).map((t) => Number(t.amount_minor));
    const result = evaluateRules({
        amount: args.amount,
        balance: args.balance,
        recentOutCount: recent.data?.length ?? 0,
        recentOutTotal: (recent.data ?? []).reduce((s, t) => s + Number(t.amount_minor), 0),
        avgOutLast30Days: monthAmounts.length ? monthAmounts.reduce((a, b) => a + b, 0) / monthAmounts.length : null,
        outCountLast30Days: monthAmounts.length,
        device: device
            ? { ageHours: (now - new Date(device.first_seen_at).getTime()) / 3_600_000, trusted: device.trusted, revoked: !!device.revoked_at }
            : null,
        sentToRecipientBefore: (previousToRecipient.count ?? 0) > 0,
        distinctInboundSenders24h: new Set((inbound.data ?? []).map((t) => t.from_account_id)).size,
        failedMfaRecent: failedMfa.count ?? 0,
    });

    return { ...result, deviceId: device?.id ?? null };
}

/** Saves the assessment. Never throws. */
export async function recordRiskEvent(args: {
    userId: string;
    accountId: string;
    transferId?: string | null;
    result: RiskResult;
}): Promise<string | null> {
    try {
        const { data, error } = await createAdminClient()
            .from("risk_events")
            .insert({
                user_id: args.userId,
                account_id: args.accountId,
                transfer_id: args.transferId ?? null,
                device_id: args.result.deviceId,
                event_type: "transfer",
                score: args.result.score,
                decision: args.result.decision,
                reasons: args.result.reasons,
            })
            .select("id")
            .single();
        if (error) throw error;
        return data.id;
    } catch (e) {
        console.error("risk_events insert failed:", e);
        return null;
    }
}
