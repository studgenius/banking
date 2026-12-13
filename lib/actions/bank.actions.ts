"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { parseStringify } from "../utils";
import { createBankAccount, getBalances, getBank, getBanks, getTransactionsByBankId, postDeposit, writeAudit } from "../server/data";
import { getLoggedInUser } from "./user.actions";

// Server actions: callable from the browser with any arguments, so each one
// checks the signed-in user before returning data.

const KIND_TO_TYPE: Record<string, string> = {
    bank: "depository",
    savings: "depository",
    card: "credit",
    mtn_momo: "other",
    orange_money: "other",
    partner_wallet: "other",
};

const KIND_LABEL: Record<string, string> = {
    bank: "Bank account",
    savings: "Savings",
    card: "Card",
    mtn_momo: "MTN MoMo",
    orange_money: "Orange Money",
    partner_wallet: "Wallet",
};

function toAccount(bank: Bank, balance: number): Account {
    return {
        id: bank.$id,
        availableBalance: bank.status === "frozen" ? 0 : balance,
        currentBalance: balance,
        officialName: bank.displayName,
        mask: bank.maskedNumber,
        institutionId: bank.provider,
        name: bank.displayName,
        type: KIND_TO_TYPE[bank.kind] ?? "other",
        subtype: KIND_LABEL[bank.kind] ?? bank.kind,
        appwriteItemId: bank.$id, // kept for the existing UI: the account's ID
        sharableId: bank.sharableId,
        status: bank.status,
        kind: bank.kind,
        currency: bank.currency,
        transactions: [],
    };
}

// All of the signed-in user's accounts with their ledger balances.
export const getAccounts = async ({ userId }: getAccountsProps) => {
    try {
        const user = await getLoggedInUser();
        if (!user || user.$id !== userId) throw new Error("Not allowed");

        const banks = await getBanks({ userId: user.$id });
        const balances = await getBalances(banks.map((b) => b.$id));
        const accounts = banks.map((b) => toAccount(b, balances[b.$id] ?? 0));

        return parseStringify({
            data: accounts,
            totalBanks: accounts.length,
            totalCurrentBalance: accounts.reduce((sum, a) => sum + a.currentBalance, 0),
        });
    } catch (error) {
        console.error("An error occurred while getting the accounts:", error);
    }
};

// One account and its transfers, only if it belongs to the signed-in user.
export const getAccount = async ({ appwriteItemId }: getAccountProps) => {
    try {
        const user = await getLoggedInUser();
        if (!user) throw new Error("Not signed in");

        const bank = await getBank({ documentId: appwriteItemId });
        if (!bank || bank.userId !== user.$id) throw new Error("Not allowed");

        const [balances, transfers] = await Promise.all([
            getBalances([bank.$id]),
            getTransactionsByBankId({ bankId: bank.$id }),
        ]);

        const transactions = transfers.map((t) => ({
            id: t.$id,
            name: t.name,
            amount: t.amount,
            date: t.$createdAt,
            paymentChannel: t.channel,
            category: t.category,
            type: t.senderBankId === bank.$id ? "debit" : "credit",
        }));

        return parseStringify({
            data: toAccount(bank, balances[bank.$id] ?? 0),
            transactions,
        });
    } catch (error) {
        console.error("An error occurred while getting the account:", error);
    }
};

// Sandbox only: credits test money so transfers can be tried end to end.
// Turned on with SANDBOX_MODE=true; never available in a real deployment.
export const addSandboxFunds = async ({ accountId, amount }: { accountId: string; amount: number }) => {
    if (process.env.SANDBOX_MODE !== "true") return { ok: false as const, error: "Sandbox funds are turned off." };
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false as const, error: "Please sign in again." };

        const bank = await getBank({ documentId: accountId });
        if (!bank || bank.userId !== user.$id) return { ok: false as const, error: "Not your account." };

        const amountMinor = Math.round(Number(amount));
        if (!Number.isFinite(amountMinor) || amountMinor <= 0 || amountMinor > 1_000_000) {
            return { ok: false as const, error: "Choose an amount between 1 and 1,000,000 FCFA." };
        }

        const transferId = await postDeposit({
            toAccountId: bank.$id,
            amountMinor,
            userId: user.$id,
            note: "Sandbox test funds",
            idempotencyKey: randomUUID(),
        });
        await writeAudit({ actorId: user.$id, action: "sandbox.deposit", targetType: "transfer", targetId: transferId, metadata: { amountMinor } });
        return { ok: true as const };
    } catch (error) {
        console.error("Sandbox deposit failed:", error);
        return { ok: false as const, error: "Could not add test funds." };
    }
};

// Accounts a customer can open themselves. They live in our XAF ledger; the
// partner bank and mobile money rails attach to them later.
const OPENABLE_ACCOUNTS = {
    bank: "Current account",
    savings: "Savings account",
} as const;
export type OpenableAccountKind = keyof typeof OPENABLE_ACCOUNTS;

// Opens a current or savings account for the signed-in user, at most one of each.
export const openAccount = async ({ kind }: { kind: OpenableAccountKind }) => {
    try {
        const user = await getLoggedInUser();
        if (!user) return { ok: false as const, error: "Please sign in again." };

        if (!Object.prototype.hasOwnProperty.call(OPENABLE_ACCOUNTS, kind)) {
            return { ok: false as const, error: "Choose a current or savings account." };
        }

        const existing = await getBanks({ userId: user.$id });
        if (existing.some((b) => b.provider === "bissobesse" && b.kind === kind)) {
            return { ok: false as const, error: `You already have a ${OPENABLE_ACCOUNTS[kind].toLowerCase()}.` };
        }

        const bank = await createBankAccount({
            userId: user.$id,
            kind,
            provider: "bissobesse",
            displayName: OPENABLE_ACCOUNTS[kind],
            externalRef: `bissobesse:${user.$id}:${kind}`,
        });
        await writeAudit({ actorId: user.$id, action: "account.open", targetType: "financial_account", targetId: bank.$id, metadata: { kind } });

        revalidatePath("/", "layout");
        return { ok: true as const, accountId: bank.$id };
    } catch (error) {
        console.error("Opening an account failed:", error);
        return { ok: false as const, error: "Could not open the account. Please try again." };
    }
};
