// Server-only data access. These functions do NOT check who is calling, so they
// must never be exported from a "use server" file. Server actions and route
// handlers call them only after checking the signed-in user.
import { ID, Query } from "node-appwrite";
import { createAdminClient } from "../appwrite";
import { parseStringify } from "../utils";
import { decryptSecret, encryptSecret } from "./crypto";

const {
    APPWRITE_DATABASE_ID: DATABASE_ID,
    APPWRITE_USER_COLLECTION_ID: USER_COLLECTION_ID,
    APPWRITE_BANK_COLLECTION_ID: BANK_COLLECTION_ID,
    APPWRITE_TRANSACTION_COLLECTION_ID: TRANSACTION_COLLECTION_ID,
} = process.env;

function withDecryptedToken(bank: any): Bank | null {
    if (!bank) return null;
    const plain = parseStringify(bank);
    plain.accessToken = decryptSecret(plain.accessToken);
    return plain;
}

export async function getUserInfo({ userId }: getUserInfoProps) {
    const { database } = await createAdminClient();
    const user = await database.listDocuments({
        databaseId: DATABASE_ID!,
        collectionId: USER_COLLECTION_ID!,
        queries: [Query.equal("userId", [userId])],
    });
    return parseStringify(user.documents[0]);
}

export async function createBankAccount(props: createBankAccountProps) {
    const { database } = await createAdminClient();
    const bankAccount = await database.createDocument({
        databaseId: DATABASE_ID!,
        collectionId: BANK_COLLECTION_ID!,
        documentId: ID.unique(),
        data: { ...props, accessToken: encryptSecret(props.accessToken) },
    });
    return parseStringify(bankAccount);
}

export async function getBanks({ userId }: getBanksProps): Promise<Bank[]> {
    const { database } = await createAdminClient();
    const banks = await database.listDocuments({
        databaseId: DATABASE_ID!,
        collectionId: BANK_COLLECTION_ID!,
        queries: [Query.equal("userId", [userId])],
    });
    return banks.documents.map((b) => withDecryptedToken(b)!);
}

export async function getBank({ documentId }: getBankProps): Promise<Bank | null> {
    const { database } = await createAdminClient();
    const bank = await database.listDocuments({
        databaseId: DATABASE_ID!,
        collectionId: BANK_COLLECTION_ID!,
        queries: [Query.equal("$id", [documentId])],
    });
    return withDecryptedToken(bank.documents[0]);
}

async function findOneBank(field: string, value: string): Promise<Bank | null> {
    const { database } = await createAdminClient();
    const bank = await database.listDocuments({
        databaseId: DATABASE_ID!,
        collectionId: BANK_COLLECTION_ID!,
        queries: [Query.equal(field, [value])],
    });
    if (bank.total !== 1) return null;
    return withDecryptedToken(bank.documents[0]);
}

export async function getBankByAccountId({ accountId }: getBankByAccountIdProps) {
    return findOneBank("accountId", accountId);
}

/**
 * Finds the bank a share ID points to. Older records stored base64 of the
 * account ID as their share ID; new ones are random. Both match directly.
 */
export async function getBankBySharableId(sharableId: string): Promise<Bank | null> {
    return findOneBank("sharableId", sharableId);
}

export async function createTransaction(transaction: CreateTransactionProps) {
    const { database } = await createAdminClient();
    const newTransaction = await database.createDocument(
        DATABASE_ID!,
        TRANSACTION_COLLECTION_ID!,
        ID.unique(),
        { channel: "online", category: "Transfer", ...transaction }
    );
    return parseStringify(newTransaction);
}

export async function getTransactionsByBankId({ bankId }: getTransactionsByBankIdProps) {
    const { database } = await createAdminClient();
    const [sent, received] = await Promise.all([
        database.listDocuments(DATABASE_ID!, TRANSACTION_COLLECTION_ID!, [Query.equal("senderBankId", bankId)]),
        database.listDocuments(DATABASE_ID!, TRANSACTION_COLLECTION_ID!, [Query.equal("receiverBankId", bankId)]),
    ]);
    return parseStringify({
        total: sent.total + received.total,
        documents: [...sent.documents, ...received.documents],
    });
}
