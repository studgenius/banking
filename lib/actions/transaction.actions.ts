"use server";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import {
    cancelHeldTransfer as cancelHeld,
    createAlert,
    createHeldTransfer,
    getBalances,
    getBank,
    getBankBySharableId,
    LedgerError,
    openComplianceCase,
    postInternalTransfer,
    releaseHeldTransfer,
    setAccountFrozen,
    writeAudit,
} from "../server/data";
import { assessTransfer, recordRiskEvent } from "../server/risk";
import { getLoggedInUser } from "./user.actions";
import { createSessionClient } from "../supabase/server";
import { demoAccountsEnabled, isDemoUserId } from "../server/demo";

const LEDGER_MESSAGES: Record<string, string> = {
    "insufficient funds": "There isn't enough money in this account.",
    "destination account is not active": "The receiving account can't accept money right now.",
    "source account is not an active account of this user": "This account can't send money right now.",
    "transfer is not on hold": "This transfer is no longer on hold.",
    "transfer not found": "This transfer is no longer on hold.",
};

const fcfa = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} FCFA`;

async function requestMeta() {
    const h = await headers();
    return { ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || null, userAgent: h.get("user-agent") };
}

/** True for demo users while demo accounts are on; they may skip two-step codes. */
async function isSandboxDemoUser() {
    if (!demoAccountsEnabled()) return false;
    const supabase = await createSessionClient();
    const { data } = await supabase.auth.getUser();
    return data.user?.app_metadata?.demo === true;
}

/** Checks a fresh code from the user's authenticator app. */
async function verifyFreshCode(code: string): Promise<boolean> {
    if (await isSandboxDemoUser()) return true;
    const supabase = await createSessionClient();
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const factor = (factors?.totp ?? []).find((f) => f.status === "verified");
    if (!factor) return false;
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: (code ?? "").trim() });
    return !error;
}

// Server action: callable from the browser, so it trusts nothing but the
// session. The sender account must belong to the signed-in user, the receiver
// is found from their share ID, and the ledger moves the money atomically.
export const submitTransfer = async ({
    senderBankId,
    sharableId,
    amount,
    name,
    email,
    idempotencyKey,
}: SubmitTransferProps): Promise<
    { ok: true; transferId: string; status: "completed" | "held"; message?: string } | { ok: false; error: string }
> => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false, error: "Please sign in again." };

        // Sending money needs a session that passed two-step sign-in.
        const supabase = await createSessionClient();
        const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        // Demo users may skip it while demo accounts are on, so testers can try transfers.
        const { data: authData } = await supabase.auth.getUser();
        const isSandboxDemo = demoAccountsEnabled() && authData.user?.app_metadata?.demo === true;
        if (aal?.currentLevel !== "aal2" && !isSandboxDemo) {
            return { ok: false, error: "Turn on two-step sign-in in Security before sending money." };
        }

        // XAF has no minor unit: amounts are whole francs.
        const amountMinor = Number(amount);
        if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
            return { ok: false, error: "Enter a whole number of FCFA greater than zero." };
        }

        const [senderBank, receiverBank] = await Promise.all([
            getBank({ documentId: senderBankId }),
            getBankBySharableId(sharableId.trim()),
        ]);

        if (!senderBank || senderBank.userId !== user.$id) {
            return { ok: false, error: "Choose one of your own accounts to send from." };
        }
        if (!receiverBank) {
            return { ok: false, error: "No account matches that share ID." };
        }
        if (receiverBank.$id === senderBank.$id) {
            return { ok: false, error: "You cannot send money to the same account." };
        }

        // Demo money stays among demo users: never to or from a real customer.
        const senderIsDemo = authData.user?.app_metadata?.demo === true;
        const receiverIsDemo = receiverBank.userId === user.$id ? senderIsDemo : await isDemoUserId(receiverBank.userId);
        if (senderIsDemo !== receiverIsDemo) {
            return { ok: false, error: "Demo accounts can only send money to other demo accounts." };
        }

        if (senderBank.status !== "active") {
            return { ok: false, error: "This account is frozen. Unfreeze it on My Banks to send money." };
        }

        // Fraud rules: score the transfer before any money moves.
        const balances = await getBalances([senderBank.$id]);
        const risk = await assessTransfer({
            userId: user.$id,
            fromAccountId: senderBank.$id,
            toAccountId: receiverBank.$id,
            amount: amountMinor,
            balance: balances[senderBank.$id] ?? 0,
        });
        const meta = await requestMeta();
        const key = idempotencyKey || randomUUID();
        const why = risk.reasons.map((r) => r.message).join("; ");

        if (risk.decision === "block") {
            const riskEventId = await recordRiskEvent({ userId: user.$id, accountId: senderBank.$id, result: risk });
            await createAlert({ userId: user.$id, kind: "transfer_blocked", riskEventId,
                title: "Transfer blocked", body: `We stopped a transfer of ${fcfa(amountMinor)}: ${why}.` });
            await writeAudit({ actorId: user.$id, action: "transfer.blocked", metadata: { amountMinor, reasons: risk.reasons }, ...meta });
            return { ok: false, error: `We blocked this transfer for your safety: ${why}.` };
        }

        if (risk.decision === "freeze") {
            const riskEventId = await recordRiskEvent({ userId: user.$id, accountId: senderBank.$id, result: risk });
            await setAccountFrozen(senderBank.$id, true, `Automatic: ${why}`);
            await openComplianceCase({ userId: user.$id, reason: why, riskEventIds: riskEventId ? [riskEventId] : [] });
            await createAlert({ userId: user.$id, kind: "account_frozen", riskEventId,
                title: "Account frozen", body: `We froze ${senderBank.displayName} and stopped a transfer of ${fcfa(amountMinor)}: ${why}. Our team will review it.` });
            await writeAudit({ actorId: user.$id, action: "account.freeze_auto", targetType: "financial_account",
                targetId: senderBank.$id, metadata: { reasons: risk.reasons }, ...meta });
            return { ok: false, error: "We froze this account and stopped the transfer while we check some unusual activity. See Security for details." };
        }

        if (risk.decision === "hold" || risk.decision === "step_up") {
            const transferId = await createHeldTransfer({
                fromAccountId: senderBank.$id,
                toAccountId: receiverBank.$id,
                amountMinor,
                idempotencyKey: key,
                userId: user.$id,
                holdReason: why,
                riskScore: risk.score,
                note: name || undefined,
                recipientEmail: email || undefined,
            });
            const riskEventId = await recordRiskEvent({ userId: user.$id, accountId: senderBank.$id, transferId, result: risk });
            await createAlert({ userId: user.$id, kind: "transfer_held", riskEventId,
                title: "Transfer waiting for your confirmation",
                body: `We held a transfer of ${fcfa(amountMinor)}: ${why}. Confirm or cancel it in Security.` });
            await writeAudit({ actorId: user.$id, action: "transfer.held", targetType: "transfer", targetId: transferId,
                metadata: { amountMinor, reasons: risk.reasons }, ...meta });
            return { ok: true, transferId, status: "held",
                message: `For your safety this transfer is on hold (${why}). Confirm it with a code in Security.` };
        }

        const transferId = await postInternalTransfer({
            fromAccountId: senderBank.$id,
            toAccountId: receiverBank.$id,
            amountMinor,
            idempotencyKey: key,
            userId: user.$id,
            note: name || undefined,
            recipientEmail: email || undefined,
        });
        await recordRiskEvent({ userId: user.$id, accountId: senderBank.$id, transferId, result: risk });

        await writeAudit({
            actorId: user.$id,
            action: "transfer.create",
            targetType: "transfer",
            targetId: transferId,
            metadata: { amountMinor, from: senderBank.$id, to: receiverBank.$id, riskScore: risk.score },
            ...meta,
        });

        return { ok: true, transferId, status: "completed" };
    } catch (error) {
        if (error instanceof LedgerError) {
            return { ok: false, error: LEDGER_MESSAGES[error.message] ?? "The transfer could not be completed." };
        }
        console.error("Transfer failed:", error);
        return { ok: false, error: "The transfer could not be completed." };
    }
};

/** Confirms a held transfer with a fresh two-step code, then moves the money. */
export const confirmHeldTransfer = async ({ transferId, code }: { transferId: string; code: string }) => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false as const, error: "Please sign in again." };
        if (!(await verifyFreshCode(code))) {
            await writeAudit({ actorId: user.$id, action: "mfa.verify_failed", ...(await requestMeta()) });
            return { ok: false as const, error: "That code didn't match. Try the newest code in your app." };
        }
        await releaseHeldTransfer(transferId, user.$id);
        await writeAudit({ actorId: user.$id, action: "transfer.release", targetType: "transfer", targetId: transferId, ...(await requestMeta()) });
        return { ok: true as const };
    } catch (error) {
        if (error instanceof LedgerError) {
            return { ok: false as const, error: LEDGER_MESSAGES[error.message] ?? "The transfer could not be completed." };
        }
        console.error("confirmHeldTransfer failed:", error);
        return { ok: false as const, error: "The transfer could not be completed." };
    }
};

/** Cancels a held transfer. No money had moved. */
export const cancelHeldTransfer = async ({ transferId }: { transferId: string }) => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false as const, error: "Please sign in again." };
        await cancelHeld(transferId, user.$id);
        await writeAudit({ actorId: user.$id, action: "transfer.cancel", targetType: "transfer", targetId: transferId, ...(await requestMeta()) });
        return { ok: true as const };
    } catch (error) {
        if (error instanceof LedgerError) {
            return { ok: false as const, error: LEDGER_MESSAGES[error.message] ?? "Could not cancel it." };
        }
        return { ok: false as const, error: "Could not cancel it." };
    }
};

/** Freezes one of the user's own accounts at once (lost phone, suspicious activity). */
export const freezeMyAccount = async ({ accountId }: { accountId: string }) => {
    const user = await getLoggedInUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };
    const bank = await getBank({ documentId: accountId });
    if (!bank || bank.userId !== user.$id) return { ok: false as const, error: "Not your account." };
    await setAccountFrozen(bank.$id, true, "Frozen by the account holder");
    await writeAudit({ actorId: user.$id, action: "account.freeze", targetType: "financial_account", targetId: bank.$id, ...(await requestMeta()) });
    await createAlert({ userId: user.$id, kind: "account_frozen", title: "Account frozen",
        body: `You froze ${bank.displayName}. No money can leave it until you unfreeze it.` });
    return { ok: true as const };
};

/**
 * Unfreezes an account the user froze, after a fresh two-step code. Accounts
 * frozen by the fraud rules stay frozen until a compliance review.
 */
export const unfreezeMyAccount = async ({ accountId, code }: { accountId: string; code: string }) => {
    const user = await getLoggedInUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };
    const bank = await getBank({ documentId: accountId });
    if (!bank || bank.userId !== user.$id) return { ok: false as const, error: "Not your account." };
    if (bank.status !== "frozen") return { ok: false as const, error: "This account isn't frozen." };
    if (bank.frozenReason?.startsWith("Automatic:")) {
        return { ok: false as const, error: "Our team froze this account after unusual activity. It will be reviewed before it can be unfrozen." };
    }
    if (!(await verifyFreshCode(code))) {
        await writeAudit({ actorId: user.$id, action: "mfa.verify_failed", ...(await requestMeta()) });
        return { ok: false as const, error: "That code didn't match. Try the newest code in your app." };
    }
    await setAccountFrozen(bank.$id, false);
    await writeAudit({ actorId: user.$id, action: "account.unfreeze", targetType: "financial_account", targetId: bank.$id, ...(await requestMeta()) });
    return { ok: true as const };
};
