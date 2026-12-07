"use server";

import { parseStringify } from "../utils";
import { createTransaction, getBank, getBankBySharableId } from "../server/data";
import { getLoggedInUser } from "./user.actions";

// Server action: callable from the browser, so it trusts nothing but the
// session. The sender bank must belong to the signed-in user, and the receiver
// is found from their share ID on the server.
export const submitTransfer = async ({
    senderBankId,
    sharableId,
    amount,
    name,
    email,
}: SubmitTransferProps): Promise<{ ok: true; transaction: any } | { ok: false; error: string }> => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false, error: "Please sign in again." };

        const amountNumber = Number(amount);
        if (!Number.isFinite(amountNumber) || amountNumber <= 0) {
            return { ok: false, error: "Enter an amount greater than zero." };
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

        // TODO (Phase 2): move the money through a real rail adapter before
        // recording the transaction. Today only the record is created.
        const transaction = await createTransaction({
            name,
            amount: String(amountNumber),
            senderId: senderBank.userId,
            senderBankId: senderBank.$id,
            receiverId: receiverBank.userId,
            receiverBankId: receiverBank.$id,
            email,
        });

        return { ok: true, transaction: parseStringify(transaction) };
    } catch (error) {
        console.error("Transfer failed:", error);
        return { ok: false, error: "The transfer could not be completed." };
    }
};
