'use server';

import { createAdminClient, createSessionClient } from "../appwrite";
import { ID } from "node-appwrite";
import { cookies } from "next/headers";
import { extractCustomerIdFromUrl, parseStringify } from "../utils";
import { CountryCode, ProcessorTokenCreateRequest, ProcessorTokenCreateRequestProcessorEnum, Products } from "plaid";

import { plaidClient } from "../plaid";
import { revalidatePath } from "next/cache";
import { addFundingSource, createDwollaCustomer } from "../server/dwolla";
import { createBankAccount, getUserInfo } from "../server/data";
import { newShareId } from "../server/crypto";

// Every export in this file is a server action: anyone can call it from the
// browser with any arguments. Never trust a user ID passed in; read the user
// from the session instead.

const {
    APPWRITE_DATABASE_ID: DATABASE_ID,
    APPWRITE_USER_COLLECTION_ID: USER_COLLECTION_ID,
} = process.env;

const SESSION_COOKIE = {
    path: "/",
    httpOnly: true,
    sameSite: "strict" as const,
    // Only plain http on a local dev server may send the cookie without TLS.
    secure: process.env.NODE_ENV === "production",
};

export const signIn = async ({ email, password }: signInProps) => {
    try {
        const { account } = await createAdminClient();
        const session = await account.createEmailPasswordSession({
            email,
            password,
        });

        //Store session in cookie
        const cookieStore = await cookies();
        cookieStore.set("appwrite-session", session.secret, SESSION_COOKIE);

        const user = await getUserInfo({ userId: session.userId })

        return parseStringify(user);
    } catch (error) {
        console.error('❌ Sign-in failed:', error);
        return null; // ❗ return something falsy but explicit
    }
}

export const signUp = async ({ password, ...userData }: SignUpParams) => {
    const { email, firstName, lastName } = userData;

    let newUserAccount;

    try {
        // 1️⃣ Create the user (admin privileges)
        const { account, database } = await createAdminClient();

        newUserAccount = await account.create({
            userId: ID.unique(),
            email,
            password,
            name: `${firstName} ${lastName}`,
        });

        if (!newUserAccount) throw new Error("Error creating user")

        const dwollaCustomerUrl = await createDwollaCustomer({
            ...userData,
            type: 'personal',
        })

        if (!dwollaCustomerUrl) throw new Error("Error creating Dwolla customer")

        const dwollaCustomerId = extractCustomerIdFromUrl(dwollaCustomerUrl);

        const newUser = await database.createDocument({
            databaseId: DATABASE_ID!,
            collectionId: USER_COLLECTION_ID!,
            documentId: ID.unique(),
            data: {
                ...userData,
                userId: newUserAccount.$id,
                dwollaCustomerId,
                dwollaCustomerUrl
            }
        })

        // 2️⃣ Create a session for the new user
        const session = await account.createEmailPasswordSession({
            email,
            password,
        });

        // 3️⃣ Store session cookie
        const cookieStore = await cookies();
        cookieStore.set("appwrite-session", session.secret, SESSION_COOKIE);

        return parseStringify(newUser);
    } catch (error) {
        console.error("Error", error);
        throw error;
    }
};

// ... your initilization functions
export async function getLoggedInUser() {
    try {
        const { account } = await createSessionClient();
        const result = await account.get();

        const user = await getUserInfo({ userId: result.$id })

        return parseStringify(user);
    } catch (error) {
        return null;
    }
}

export const logoutAccount = async () => {
    try {
        const { account } = await createSessionClient();

        (await cookies()).delete('appwrite-session');
        await account.deleteSession({ sessionId: 'current' });
    } catch (error) {
        return null;
    }
}

export const createLinkToken = async (_user?: User) => {
    try {
        // Ignore the argument: the link token is always for the signed-in user.
        const user = await getLoggedInUser();
        if (!user) throw new Error("Not signed in");

        const tokenParams = {
            user: {
                client_user_id: user.$id
            },
            client_name: `${user.firstName} ${user.lastName}`,
            products: ["auth", "transactions"] as Products[],
            language: 'en',
            country_codes: ['US'] as CountryCode[],
        }
        const response = await plaidClient.linkTokenCreate(tokenParams);

        return parseStringify({ linkToken: response.data.link_token })
    } catch (error) {
        console.log(error);
    }
}

export const exchangePublicToken = async ({
    publicToken,
}: exchangePublicTokenProps) => {
    try {
        // The bank is always linked to the signed-in user, never to a user sent by the browser.
        const user = await getLoggedInUser();
        if (!user) throw new Error("Not signed in");

        // Exchange public token for access token and item ID
        const response = await plaidClient.itemPublicTokenExchange({
            public_token: publicToken,
        });

        const accessToken = response.data.access_token;
        const itemId = response.data.item_id;

        // Get account information from Plaid using the access token
        const accountResponse = await plaidClient.accountsGet({
            access_token: accessToken,
        });

        const accountData = accountResponse.data.accounts[0];

        // Create a processor token for Dwolla using the access token and account ID
        const request: ProcessorTokenCreateRequest = {
            access_token: accessToken,
            account_id: accountData.account_id,
            processor: "dwolla" as ProcessorTokenCreateRequestProcessorEnum,
        };

        const processorTokenResponse = await plaidClient.processorTokenCreate(request);
        const processorToken = processorTokenResponse.data.processor_token;

        // Create a funding source URL for the account using the Dwolla customer ID, processor token, and bank name
        const fundingSourceUrl = await addFundingSource({
            dwollaCustomerId: user.dwollaCustomerId,
            processorToken,
            bankName: accountData.name,
        });

        // If the funding source URL is not created, throw an error
        if (!fundingSourceUrl) throw Error;

        // Create a bank account using the user ID, item ID, account ID, access token, funding source URL, and sharable ID
        await createBankAccount({
            userId: user.$id,
            bankId: itemId,
            accountId: accountData.account_id,
            accessToken,
            fundingSourceUrl,
            sharableId: newShareId(),
        });

        // Revalidate the path to reflect the changes
        revalidatePath("/");

        // Return a successful message
        return parseStringify({
            publicTokenExchange: "complete",
        });

    } catch (error) {
        console.log("An error occured while creating exchanging token:", error);
    }
}
