// Creates the Appwrite database and collections this app needs, then prints
// the env vars to copy into .env.local and Vercel.
//
// Usage:
//   APPWRITE_ENDPOINT=https://cloud.appwrite.io/v1 \
//   APPWRITE_PROJECT=<project id> \
//   APPWRITE_API_KEY=<key with databases.read/write, collections.read/write, attributes.read/write, indexes.read/write> \
//   node scripts/setup-appwrite.mjs
//
// Safe to re-run: anything that already exists is skipped.
import { Client, Databases } from "node-appwrite";

const { APPWRITE_ENDPOINT, APPWRITE_PROJECT, APPWRITE_API_KEY } = process.env;
if (!APPWRITE_ENDPOINT || !APPWRITE_PROJECT || !APPWRITE_API_KEY) {
    console.error("Set APPWRITE_ENDPOINT, APPWRITE_PROJECT and APPWRITE_API_KEY first.");
    process.exit(1);
}

const db = new Databases(
    new Client().setEndpoint(APPWRITE_ENDPOINT).setProject(APPWRITE_PROJECT).setKey(APPWRITE_API_KEY)
);

const DATABASE_ID = "banking";

// [key, size, required]
const COLLECTIONS = {
    users: {
        attributes: [
            ["userId", 64, true], ["email", 320, true], ["firstName", 100, true], ["lastName", 100, true],
            ["address1", 255, false], ["apt", 100, false], ["city", 100, false], ["state", 100, false],
            ["postalCode", 20, false], ["dateOfBirth", 20, false], ["ssn", 20, false],
            ["dwollaCustomerId", 100, false], ["dwollaCustomerUrl", 255, false],
        ],
        indexes: [["userId"]],
    },
    banks: {
        attributes: [
            ["userId", 64, true], ["bankId", 255, true], ["accountId", 255, true],
            // Encrypted tokens are longer than the raw Plaid token.
            ["accessToken", 1024, true], ["fundingSourceUrl", 255, false], ["sharableId", 255, true],
        ],
        indexes: [["userId"], ["accountId"], ["sharableId"]],
    },
    transactions: {
        attributes: [
            ["name", 255, false], ["amount", 50, true], ["channel", 50, false], ["category", 100, false],
            ["senderId", 64, true], ["senderBankId", 64, true], ["receiverId", 64, true],
            ["receiverBankId", 64, true], ["email", 320, false],
        ],
        indexes: [["senderBankId"], ["receiverBankId"]],
    },
};

const ignoreExists = async (fn) => {
    try { return await fn(); } catch (e) { if (e?.code !== 409) throw e; }
};

async function waitForAttribute(collectionId, key) {
    for (let i = 0; i < 60; i++) {
        const attr = await db.getAttribute({ databaseId: DATABASE_ID, collectionId, key });
        if (attr.status === "available") return;
        if (attr.status === "failed") throw new Error(`Attribute ${collectionId}.${key} failed`);
        await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`Timed out waiting for ${collectionId}.${key}`);
}

await ignoreExists(() => db.create({ databaseId: DATABASE_ID, name: "Banking" }));

for (const [collectionId, spec] of Object.entries(COLLECTIONS)) {
    await ignoreExists(() => db.createCollection({ databaseId: DATABASE_ID, collectionId, name: collectionId }));
    for (const [key, size, required] of spec.attributes) {
        await ignoreExists(() => db.createStringAttribute({ databaseId: DATABASE_ID, collectionId, key, size, required }));
    }
    for (const [key] of spec.attributes) await waitForAttribute(collectionId, key);
    for (const attrs of spec.indexes) {
        await ignoreExists(() =>
            db.createIndex({ databaseId: DATABASE_ID, collectionId, key: `idx_${attrs.join("_")}`, type: "key", attributes: attrs })
        );
    }
    console.log(`✓ ${collectionId}`);
}

console.log(`
Add these to .env.local and to Vercel (Production and Preview):

NEXT_PUBLIC_APPWRITE_ENDPOINT=${APPWRITE_ENDPOINT}
NEXT_PUBLIC_APPWRITE_PROJECT=${APPWRITE_PROJECT}
NEXT_APPWRITE_KEY=<a server API key>
APPWRITE_DATABASE_ID=${DATABASE_ID}
APPWRITE_USER_COLLECTION_ID=users
APPWRITE_BANK_COLLECTION_ID=banks
APPWRITE_TRANSACTION_COLLECTION_ID=transactions
`);
