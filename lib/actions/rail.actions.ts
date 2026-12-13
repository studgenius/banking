"use server";

// Mobile money in and out (MTN MoMo, Orange Money, and the sandbox rail on
// test deployments). Callable from the browser, so every action checks the
// session and ownership before doing anything.
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { createAlert, getBalances, getBank, getBanks, LedgerError, openComplianceCase, setAccountFrozen, writeAudit } from "../server/data";
import { assessTransfer, recordRiskEvent } from "../server/risk";
import { listRailOperations, refreshRailOperation, startRailCollection, startRailPayout, getRailOperation, type RailOperation } from "../server/rails";
import { hasStrongSession, verifyFreshCode } from "../server/step-up";
import { listRails, railReady, RailError, type RailProvider } from "../rails";
import { normalizeCameroonMsisdn } from "../rails/msisdn";
import { getLoggedInUser } from "./user.actions";
import { isDemoUserId } from "../server/demo";

export type RailOption = {
    provider: RailProvider;
    displayName: string;
    ready: boolean;
    canAddMoney: boolean;
    canSendMoney: boolean;
    note?: string;
};

type ActionResult =
    | { ok: true; operation: RailOperation; message: string }
    | { ok: false; error: string; needsCode?: boolean };

const MIN_AMOUNT = 100; // FCFA

const LEDGER_MESSAGES: Record<string, string> = {
    "insufficient funds": "There isn't enough money in this account.",
    "destination account is not active": "This account can't receive money right now.",
    "source account is not an active account of this user": "This account can't send money right now.",
};

const fcfa = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} FCFA`;

async function requestMeta() {
    const h = await headers();
    return { ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || null, userAgent: h.get("user-agent") };
}

function statusMessage(op: RailOperation, kind: "in" | "out") {
    if (op.status === "succeeded") return kind === "in" ? `${fcfa(op.amountMinor)} added to your account.` : `${fcfa(op.amountMinor)} sent to ${op.counterparty}.`;
    if (op.status === "failed") return `It didn't go through: ${op.failureReason ?? "the provider refused it"}.${kind === "out" ? " The money is back in your account." : ""}`;
    if (op.redirectUrl) return "Finish the payment on the provider's page.";
    return kind === "in" ? "Approve the payment on your phone. We'll add the money once the provider confirms." : "Sent to the provider. We'll confirm when it arrives.";
}

function railOptions(): RailOption[] {
    return listRails().map((r) => ({
        provider: r.provider,
        displayName: r.displayName,
        ready: railReady(r),
        canAddMoney: railReady(r) && r.supports.collection,
        canSendMoney: railReady(r) && r.supports.payout,
        note: r.unavailableReason,
    }));
}

export const getMobileMoneyOverview = async () => {
    const user = await getLoggedInUser();
    if (!user) return null;
    const [banks, operations] = await Promise.all([getBanks({ userId: user.$id }), listRailOperations(user.$id)]);
    const balances = await getBalances(banks.map((b) => b.$id));
    return {
        rails: railOptions(),
        accounts: banks.map((b) => ({ id: b.$id, name: b.displayName, status: b.status, balance: balances[b.$id] ?? 0 })),
        operations,
    };
};

function parseCommon(input: { accountId: string; provider: string; amount: string | number; phone: string }) {
    const amountMinor = Number(input.amount);
    if (!Number.isInteger(amountMinor) || amountMinor < MIN_AMOUNT) {
        return { error: `Enter a whole number of FCFA, at least ${MIN_AMOUNT}.` } as const;
    }
    const msisdn = normalizeCameroonMsisdn(String(input.phone ?? ""));
    if (!msisdn) return { error: "Enter a Cameroon mobile number, for example 6 70 00 00 00." } as const;
    const rail = railOptions().find((r) => r.provider === input.provider);
    if (!rail) return { error: "Choose a payment method." } as const;
    return { amountMinor, msisdn, rail } as const;
}

/** Demo money must never reach a real wallet, and real money never a demo account. */
async function demoRailRefusal(userId: string, provider: string) {
    if (provider === "sandbox") return null;
    return (await isDemoUserId(userId)) ? "Demo accounts can only use the sandbox mobile money rail." : null;
}

/** Adds money to one of the user's accounts from their mobile money wallet. */
export const topUpFromMobileMoney = async (input: {
    accountId: string;
    provider: string;
    amount: string | number;
    phone: string;
    idempotencyKey?: string;
}): Promise<ActionResult> => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false, error: "Please sign in again." };
        const parsed = parseCommon(input);
        if ("error" in parsed) return { ok: false, error: parsed.error as string };
        if (!parsed.rail.canAddMoney) return { ok: false, error: parsed.rail.note ?? `${parsed.rail.displayName} can't be used to add money yet.` };
        const demoRefusal = await demoRailRefusal(user.$id, parsed.rail.provider);
        if (demoRefusal) return { ok: false, error: demoRefusal };

        const bank = await getBank({ documentId: input.accountId });
        if (!bank || bank.userId !== user.$id) return { ok: false, error: "Choose one of your own accounts." };
        if (bank.status !== "active") return { ok: false, error: "This account is frozen." };

        const op = await startRailCollection({
            userId: user.$id,
            accountId: bank.$id,
            provider: parsed.rail.provider,
            amountMinor: parsed.amountMinor,
            msisdn: parsed.msisdn,
            idempotencyKey: input.idempotencyKey || randomUUID(),
            note: `Recharge ${parsed.rail.displayName}`,
        });
        await writeAudit({ actorId: user.$id, action: "rail.collection", targetType: "rail_operation", targetId: op.id,
            metadata: { provider: op.provider, amountMinor: op.amountMinor, status: op.status }, ...(await requestMeta()) });
        return { ok: true, operation: op, message: statusMessage(op, "in") };
    } catch (error) {
        return failure(error);
    }
};

/**
 * Sends money from one of the user's accounts to a mobile money wallet. Needs
 * two-step sign-in, and runs the fraud rules first. When the rules ask for a
 * step-up, the user confirms with a fresh code in the same form.
 */
export const sendToMobileMoney = async (input: {
    accountId: string;
    provider: string;
    amount: string | number;
    phone: string;
    code?: string;
    idempotencyKey?: string;
}): Promise<ActionResult> => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false, error: "Please sign in again." };
        if (!(await hasStrongSession())) return { ok: false, error: "Turn on two-step sign-in in Security before sending money." };

        const parsed = parseCommon(input);
        if ("error" in parsed) return { ok: false, error: parsed.error as string };
        if (!parsed.rail.canSendMoney) return { ok: false, error: parsed.rail.note ?? `${parsed.rail.displayName} can't receive payouts yet.` };
        const demoRefusal = await demoRailRefusal(user.$id, parsed.rail.provider);
        if (demoRefusal) return { ok: false, error: demoRefusal };

        const bank = await getBank({ documentId: input.accountId });
        if (!bank || bank.userId !== user.$id) return { ok: false, error: "Choose one of your own accounts." };
        if (bank.status !== "active") return { ok: false, error: "This account is frozen. Unfreeze it on My Banks to send money." };

        const balances = await getBalances([bank.$id]);
        const risk = await assessTransfer({
            userId: user.$id,
            fromAccountId: bank.$id,
            toAccountId: null,
            counterparty: parsed.msisdn,
            amount: parsed.amountMinor,
            balance: balances[bank.$id] ?? 0,
        });
        const meta = await requestMeta();
        const why = risk.reasons.map((r) => r.message).join("; ");

        if (risk.decision === "block") {
            const riskEventId = await recordRiskEvent({ userId: user.$id, accountId: bank.$id, result: risk });
            await createAlert({ userId: user.$id, kind: "transfer_blocked", riskEventId, title: "Payout blocked",
                body: `We stopped a payout of ${fcfa(parsed.amountMinor)} to ${parsed.msisdn}: ${why}.` });
            await writeAudit({ actorId: user.$id, action: "rail.payout_blocked", metadata: { reasons: risk.reasons }, ...meta });
            return { ok: false, error: `We blocked this payout for your safety: ${why}.` };
        }
        if (risk.decision === "freeze") {
            const riskEventId = await recordRiskEvent({ userId: user.$id, accountId: bank.$id, result: risk });
            await setAccountFrozen(bank.$id, true, `Automatic: ${why}`);
            await openComplianceCase({ userId: user.$id, reason: why, riskEventIds: riskEventId ? [riskEventId] : [] });
            await createAlert({ userId: user.$id, kind: "account_frozen", riskEventId, title: "Account frozen",
                body: `We froze ${bank.displayName} and stopped a payout of ${fcfa(parsed.amountMinor)}: ${why}. Our team will review it.` });
            await writeAudit({ actorId: user.$id, action: "account.freeze_auto", targetType: "financial_account", targetId: bank.$id,
                metadata: { reasons: risk.reasons }, ...meta });
            return { ok: false, error: "We froze this account and stopped the payout while we check some unusual activity. See Security for details." };
        }
        if (risk.decision === "hold" || risk.decision === "step_up") {
            if (!input.code) {
                return { ok: false, needsCode: true, error: `For your safety, confirm this payout with a code from your authenticator app (${why}).` };
            }
            if (!(await verifyFreshCode(input.code))) {
                await writeAudit({ actorId: user.$id, action: "mfa.verify_failed", ...meta });
                return { ok: false, needsCode: true, error: "That code didn't match. Try the newest code in your app." };
            }
        }

        const op = await startRailPayout({
            userId: user.$id,
            accountId: bank.$id,
            provider: parsed.rail.provider,
            amountMinor: parsed.amountMinor,
            msisdn: parsed.msisdn,
            idempotencyKey: input.idempotencyKey || randomUUID(),
            note: `Envoi ${parsed.rail.displayName}`,
        });
        await recordRiskEvent({ userId: user.$id, accountId: bank.$id, transferId: op.transferId, result: risk });
        await writeAudit({ actorId: user.$id, action: "rail.payout", targetType: "rail_operation", targetId: op.id,
            metadata: { provider: op.provider, amountMinor: op.amountMinor, status: op.status, riskScore: risk.score }, ...meta });
        return { ok: true, operation: op, message: statusMessage(op, "out") };
    } catch (error) {
        return failure(error);
    }
};

/** Asks the provider again about one of the user's pending operations. */
export const refreshMyRailOperation = async ({ operationId }: { operationId: string }): Promise<ActionResult> => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false, error: "Please sign in again." };
        const existing = await getRailOperation(operationId);
        if (!existing || existing.userId !== user.$id) return { ok: false, error: "Not found." };
        const op = (await refreshRailOperation(operationId)) ?? existing;
        return { ok: true, operation: op, message: statusMessage(op, op.direction === "collection" ? "in" : "out") };
    } catch (error) {
        return failure(error);
    }
};

function failure(error: unknown): { ok: false; error: string } {
    if (error instanceof LedgerError) return { ok: false, error: LEDGER_MESSAGES[error.message] ?? "It could not be completed." };
    if (error instanceof RailError) return { ok: false, error: error.message };
    console.error("mobile money action failed:", error);
    return { ok: false, error: "It could not be completed. Please try again." };
}
