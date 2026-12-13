"use server";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { getBank, getBankBySharableId, LedgerError, postInternalTransfer, writeAudit } from "../server/data";
import { getLoggedInUser } from "./user.actions";
import { createSessionClient } from "../supabase/server";
import { demoAccountsEnabled } from "../server/demo";

const LEDGER_MESSAGES: Record<string, string> = {
    "insufficient funds": "There isn't enough money in this account.",
    "destination account is not active": "The receiving account can't accept money right now.",
    "source account is not an active account of this user": "This account can't send money right now.",
};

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
}: SubmitTransferProps): Promise<{ ok: true; transferId: string } | { ok: false; error: string }> => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false, error: "Please sign in again." };

        // Sending money needs a session that passed two-step sign-in.
        const supabase = await createSessionClient();
        const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        // Demo users on sandbox previews may skip it, so testers can try transfers.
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

        // TODO (Phase 3): run the risk engine here and hold or step up when needed.
        const transferId = await postInternalTransfer({
            fromAccountId: senderBank.$id,
            toAccountId: receiverBank.$id,
            amountMinor,
            idempotencyKey: idempotencyKey || randomUUID(),
            userId: user.$id,
            note: name || undefined,
            recipientEmail: email || undefined,
        });

        const h = await headers();
        await writeAudit({
            actorId: user.$id,
            action: "transfer.create",
            targetType: "transfer",
            targetId: transferId,
            ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
            userAgent: h.get("user-agent"),
            metadata: { amountMinor, from: senderBank.$id, to: receiverBank.$id },
        });

        return { ok: true, transferId };
    } catch (error) {
        if (error instanceof LedgerError) {
            return { ok: false, error: LEDGER_MESSAGES[error.message] ?? "The transfer could not be completed." };
        }
        console.error("Transfer failed:", error);
        return { ok: false, error: "The transfer could not be completed." };
    }
};
