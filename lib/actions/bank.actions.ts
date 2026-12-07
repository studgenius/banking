
"use server";

import {
    ACHClass,
    CountryCode,
    TransferAuthorizationCreateRequest,
    TransferCreateRequest,
    TransferNetwork,
    TransferType,
} from "plaid";

import { plaidClient } from "../plaid";
import { parseStringify } from "../utils";

import { getBanks, getBank, getTransactionsByBankId } from "../server/data";
import { getLoggedInUser } from "./user.actions";

// Server actions: callable from the browser with any arguments, so each one
// checks the signed-in user before returning data.


// Get multiple bank accounts
export const getAccounts = async ({ userId }: getAccountsProps) => {
    try {
        const user = await getLoggedInUser();
        if (!user || user.$id !== userId) throw new Error("Not allowed");

        // get banks from db
        const banks = await getBanks({ userId: user.$id });

        const accounts = await Promise.all(
            banks?.map(async (bank: Bank) => {
                // get each account info from plaid
                const accountsResponse = await plaidClient.accountsGet({
                    access_token: bank.accessToken,
                });
                const accountData = accountsResponse.data.accounts[0];

                // get institution info from plaid
                const institution = await getInstitution({
                    institutionId: accountsResponse.data.item.institution_id!,
                });

                const account = {
                    id: accountData.account_id,
                    availableBalance: accountData.balances.available!,
                    currentBalance: accountData.balances.current!,
                    institutionId: institution.institution_id,
                    name: accountData.name,
                    officialName: accountData.official_name,
                    mask: accountData.mask!,
                    type: accountData.type as string,
                    subtype: accountData.subtype! as string,
                    appwriteItemId: bank.$id,
                    sharableId: bank.sharableId,
                };

                return account;
            })
        );

        const totalBanks = accounts.length;
        const totalCurrentBalance = accounts.reduce((total, account) => {
            return total + account.currentBalance;
        }, 0);

        return parseStringify({ data: accounts, totalBanks, totalCurrentBalance, next: { tags: ["accounts"] } });
    } catch (error) {
        console.error("An error occurred while getting the accounts:", error);
    }
};

// Get one bank account
export const getAccount = async ({ appwriteItemId }: getAccountProps) => {
    try {
        const user = await getLoggedInUser();
        if (!user) throw new Error("Not signed in");

        // get bank from db, and only if it belongs to the signed-in user
        const bank = await getBank({ documentId: appwriteItemId });
        if (!bank || bank.userId !== user.$id) throw new Error("Not allowed");

        // get account info from plaid
        const accountsResponse = await plaidClient.accountsGet({
            access_token: bank.accessToken,
        });
        const accountData = accountsResponse.data.accounts[0];

        // get transfer transactions from appwrite
        const transferTransactionsData = await getTransactionsByBankId({
            bankId: bank.$id,
        });

        const transferTransactions = transferTransactionsData.documents.map(
            (transferData: Transaction) => ({
                id: transferData.$id,
                name: transferData.name!,
                amount: transferData.amount!,
                date: transferData.$createdAt,
                paymentChannel: transferData.channel,
                category: transferData.category,
                type: transferData.senderBankId === bank.$id ? "debit" : "credit",
            })
        );

        // get institution info from plaid
        const institution = await getInstitution({
            institutionId: accountsResponse.data.item.institution_id!,
        });

        const transactions = await getTransactions({
            accessToken: bank?.accessToken,
        });

        const account = {
            id: accountData.account_id,
            availableBalance: accountData.balances.available!,
            currentBalance: accountData.balances.current!,
            institutionId: institution.institution_id,
            name: accountData.name,
            officialName: accountData.official_name,
            mask: accountData.mask!,
            type: accountData.type as string,
            subtype: accountData.subtype! as string,
            appwriteItemId: bank.$id,
        };

        // sort transactions by date such that the most recent transaction is first
        const allTransactions = [...transactions, ...transferTransactions].sort(
            (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        );

        return parseStringify({
            data: account,
            transactions: allTransactions,
            next: { tags: ["accounts"] }
        });
    } catch (error) {
        console.error("An error occurred while getting the account:", error);
    }
};

// Get bank info
const getInstitution = async ({
    institutionId,
}: getInstitutionProps) => {
    try {
        const institutionResponse = await plaidClient.institutionsGetById({
            institution_id: institutionId,
            country_codes: ["US"] as CountryCode[],
        });

        const intitution = institutionResponse.data.institution;

        return parseStringify(intitution);
    } catch (error) {
        console.error("An error occurred while getting the accounts:", error);
    }
};

// Get transactions
const getTransactions = async ({
    accessToken,
}: getTransactionsProps) => {
    let hasMore = true;
    let transactions: any = [];

    try {
        // Iterate through each page of new transaction updates for item
        while (hasMore) {
            const response = await plaidClient.transactionsSync({
                access_token: accessToken,
            });

            const data = response.data;

            transactions = response.data.added.map((transaction) => ({
                id: transaction.transaction_id,
                name: transaction.name,
                paymentChannel: transaction.payment_channel,
                type: transaction.payment_channel,
                accountId: transaction.account_id,
                amount: transaction.amount,
                pending: transaction.pending,
                category: transaction.personal_finance_category ? transaction.personal_finance_category.primary : "",
                date: transaction.date,
                image: transaction.logo_url,
            }));

            hasMore = data.has_more;
        }

        return parseStringify(transactions);
    } catch (error) {
        console.error("An error occurred while getting the accounts:", error);
    }
};

/*export const updateBankBalance = async ({
    bankId,
    newBalance,
}: {
    bankId: string;
    newBalance: number;
}) => {
    try {
        const { database } = await createAdminClient();

        const updatedBank = await database.updateDocument({
            databaseId: DATABASE_ID!,
            collectionId: BANK_COLLECTION_ID!,
            documentId: bankId,
            data: {
                currentBalance: newBalance,
            },
        });

        return parseStringify(updatedBank);
    } catch (error) {
        console.error("❌ Failed to update bank balance:", error);
        throw error;
    }
};*/