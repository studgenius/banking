// Demo accounts for sandbox testing. Server only, and never exported from a
// "use server" file.
//
// Demo sign-in works when ALLOW_DEMO_ACCOUNTS=true, or on sandbox previews
// (SANDBOX_MODE=true and VERCEL_ENV is not production). Otherwise demo emails
// are refused at sign-in even if the users exist in the database. Demo money
// can never move to or from a real customer's account.
import { createAdminClient } from "../supabase/server";
import { createBankAccount, getBanks, postDeposit } from "./data";

export const DEMO_EMAIL_DOMAIN = process.env.DEMO_EMAIL_DOMAIN?.trim() || "demo.bissobesse.test";
export const DEMO_PASSWORD = "Sandbox-Demo-2026!";

type DemoAccount = { key: string; kind: string; displayName: string; mask: string; balance: number };
export type DemoPersona = {
    id: string;
    firstName: string;
    lastName: string;
    city: string;
    accounts: DemoAccount[];
};

// Balances are whole FCFA (XAF has no minor unit).
export const DEMO_PERSONAS: DemoPersona[] = [
    {
        id: "amina",
        firstName: "Amina",
        lastName: "Ngono",
        city: "Yaoundé",
        accounts: [
            { key: "current", kind: "bank", displayName: "Compte courant", mask: "4821", balance: 750_000 },
            { key: "momo", kind: "mtn_momo", displayName: "MTN MoMo", mask: "6712", balance: 85_000 },
        ],
    },
    {
        id: "paul",
        firstName: "Paul",
        lastName: "Mbarga",
        city: "Douala",
        accounts: [
            { key: "current", kind: "bank", displayName: "Compte courant", mask: "3307", balance: 1_200_000 },
            { key: "savings", kind: "savings", displayName: "Épargne", mask: "9150", balance: 2_500_000 },
        ],
    },
    {
        id: "fatou",
        firstName: "Fatou",
        lastName: "Bello",
        city: "Garoua",
        accounts: [{ key: "orange", kind: "orange_money", displayName: "Orange Money", mask: "5544", balance: 45_000 }],
    },
];

export function demoEmail(persona: DemoPersona) {
    return `${persona.id}@${DEMO_EMAIL_DOMAIN}`;
}

export function isDemoEmail(email: string) {
    return email.trim().toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN}`);
}

/**
 * Demo accounts are on when ALLOW_DEMO_ACCOUNTS=true (any deployment,
 * production included: remove it before launch), or on sandbox previews
 * (SANDBOX_MODE=true and not Vercel production).
 */
export function demoAccountsEnabled() {
    if (process.env.ALLOW_DEMO_ACCOUNTS?.trim() === "true") return true;
    return process.env.SANDBOX_MODE === "true" && process.env.VERCEL_ENV !== "production";
}

/** True if this user was created as a demo user. */
export async function isDemoUserId(userId: string): Promise<boolean> {
    const { data } = await createAdminClient().auth.admin.getUserById(userId);
    return data?.user?.app_metadata?.demo === true;
}

async function findUserIdByEmail(email: string): Promise<string | null> {
    const admin = createAdminClient();
    for (let page = 1; page <= 20; page++) {
        const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
        if (error) throw new Error(`listUsers: ${error.message}`);
        const match = data.users.find((u) => u.email?.toLowerCase() === email);
        if (match) return match.id;
        if (data.users.length < 200) return null;
    }
    return null;
}

/**
 * Creates the demo user (confirmed, with the shared demo password) and its
 * accounts and opening balances, if they are missing. Safe to call on every
 * demo sign-in: balances are seeded once per account (idempotency key).
 */
export async function ensureDemoPersona(persona: DemoPersona): Promise<string> {
    if (!demoAccountsEnabled()) throw new Error("Demo accounts are turned off");
    const admin = createAdminClient();
    const email = demoEmail(persona);
    const attributes = {
        password: DEMO_PASSWORD,
        email_confirm: true,
        user_metadata: { first_name: persona.firstName, last_name: persona.lastName, preferred_language: "fr" },
        app_metadata: { demo: true },
    };

    let userId = await findUserIdByEmail(email);
    if (userId) {
        // Reset the password and flag in case someone changed them.
        const { error } = await admin.auth.admin.updateUserById(userId, attributes);
        if (error) throw new Error(`updateUser: ${error.message}`);
    } else {
        const { data, error } = await admin.auth.admin.createUser({ email, ...attributes });
        if (error || !data.user) throw new Error(`createUser: ${error?.message ?? "no user"}`);
        userId = data.user.id;
    }

    // The sign-up trigger made the profile; add the city.
    await admin.from("profiles").update({ city: persona.city }).eq("id", userId);

    const existing = await getBanks({ userId });
    for (const account of persona.accounts) {
        const externalRef = `demo:${persona.id}:${account.key}`;
        let bank = existing.find((b) => b.provider === "demo_sandbox" && b.accountId === externalRef);
        if (!bank) {
            bank = await createBankAccount({
                userId,
                kind: account.kind,
                provider: "demo_sandbox",
                displayName: account.displayName,
                maskedNumber: account.mask,
                externalRef,
            });
        }
        await postDeposit({
            toAccountId: bank.$id,
            amountMinor: account.balance,
            userId,
            note: "Solde d'ouverture (démo)",
            idempotencyKey: `demo-seed:${bank.$id}`,
        });
    }

    return userId;
}
