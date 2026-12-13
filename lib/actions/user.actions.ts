'use server';

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { CountryCode, Products } from "plaid";

import { plaidClient } from "../plaid";
import { parseStringify } from "../utils";
import { createSessionClient } from "../supabase/server";
import { createBankAccount, getUserInfo, updateProfile, writeAudit } from "../server/data";
import { registerDevice } from "../server/devices";
import { DEMO_PERSONAS, DEMO_PASSWORD, demoAccountsEnabled, demoEmail, ensureDemoPersona, isDemoEmail } from "../server/demo";

// Every export in this file is a server action: anyone can call it from the
// browser with any arguments. Never trust a user ID passed in; read the user
// from the session instead.

async function requestMeta() {
    const h = await headers();
    const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    return { ip, userAgent: h.get("user-agent"), origin: h.get("origin") ?? `https://${h.get("host")}` };
}

// Turns a Supabase or database error into a message that says what to fix.
function signInErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error ?? "");
    const missing = message.match(/([A-Z_]+) (?:\(or [A-Z_]+\) )?is not set/);
    if (missing) {
        return `The app is missing its Supabase setting ${missing[1]}. Add it in Vercel for this environment and redeploy.`;
    }
    if (/invalid api key|jwt|apikey/i.test(message)) {
        return "The Supabase keys don't match the Supabase project. Check the environment variables and redeploy.";
    }
    if (/permission denied|42501|relation .* does not exist|schema cache/i.test(message)) {
        return "The database isn't set up yet. Run the SQL files in supabase/migrations on the Supabase project.";
    }
    if (/fetch failed|ENOTFOUND|ECONNREFUSED/i.test(message)) {
        return "The app can't reach Supabase. Check NEXT_PUBLIC_SUPABASE_URL.";
    }
    return "Sign-in failed. Please try again.";
}

async function finishSignIn(userId: string, meta: Awaited<ReturnType<typeof requestMeta>>, action: string): Promise<SignInResult> {
    await writeAudit({ actorId: userId, action, ...meta });
    await registerDevice(userId, meta.userAgent, meta.ip);
    const user = await getUserInfo({ userId });
    if (!user) return { ok: false, error: "Your profile could not be loaded. Please try again." };
    return { ok: true, user: parseStringify(user) };
}

export const signIn = async ({ email, password }: signInProps): Promise<SignInResult> => {
    const meta = await requestMeta();
    if (isDemoEmail(email) && !demoAccountsEnabled()) {
        return { ok: false, error: "Demo accounts only work on sandbox previews." };
    }
    try {
        const supabase = await createSessionClient();
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error || !data.user) {
            await writeAudit({ action: "auth.sign_in_failed", metadata: { email, code: error?.code ?? null }, ...meta });
            if (error?.code === "email_not_confirmed") {
                return { ok: false, error: "Confirm your email first: open the link we sent you, then sign in." };
            }
            if (error?.code === "invalid_credentials" || error?.status === 400) {
                return { ok: false, error: "Wrong email or password." };
            }
            return { ok: false, error: signInErrorMessage(error) };
        }
        return await finishSignIn(data.user.id, meta, "auth.sign_in");
    } catch (error) {
        console.error("Sign-in failed:", error);
        return { ok: false, error: signInErrorMessage(error) };
    }
};

// Sandbox previews only: creates the demo user and balances if needed, then
// signs in as that user.
export const signInAsDemo = async ({ personaId }: { personaId: string }): Promise<SignInResult> => {
    if (!demoAccountsEnabled()) return { ok: false, error: "Demo accounts only work on sandbox previews." };
    const persona = DEMO_PERSONAS.find((p) => p.id === personaId);
    if (!persona) return { ok: false, error: "Unknown demo account." };
    const meta = await requestMeta();
    try {
        await ensureDemoPersona(persona);
        const supabase = await createSessionClient();
        const { data, error } = await supabase.auth.signInWithPassword({ email: demoEmail(persona), password: DEMO_PASSWORD });
        if (error || !data.user) return { ok: false, error: signInErrorMessage(error) };
        return await finishSignIn(data.user.id, meta, "auth.sign_in_demo");
    } catch (error) {
        console.error("Demo sign-in failed:", error);
        return { ok: false, error: signInErrorMessage(error) };
    }
};

export const signUp = async ({ password, ...userData }: SignUpParams): Promise<SignUpResult> => {
    const { email, firstName, lastName } = userData;
    const meta = await requestMeta();
    if (isDemoEmail(email)) return { ok: false, error: "This email address is reserved for demo accounts." };
    try {
        const supabase = await createSessionClient();
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                emailRedirectTo: `${meta.origin}/auth/callback`,
                data: { first_name: firstName, last_name: lastName, preferred_language: "fr" },
            },
        });
        if (error || !data.user) {
            return { ok: false, error: error?.message ?? "Sign-up failed." };
        }

        // The profile row is created by a database trigger; fill in the rest.
        await updateProfile(data.user.id, {
            address_line: userData.address1 || null,
            city: userData.city || null,
            date_of_birth: userData.dateOfBirth || null,
        });
        await writeAudit({ actorId: data.user.id, action: "auth.sign_up", ...meta });

        // With email confirmation on (the Supabase default), there is no session yet.
        if (!data.session) return { ok: true, needsEmailConfirmation: true };
        await registerDevice(data.user.id, meta.userAgent, meta.ip);

        return { ok: true, needsEmailConfirmation: false, user: parseStringify(await getUserInfo({ userId: data.user.id })) };
    } catch (error) {
        console.error("Sign-up failed:", error);
        return { ok: false, error: "Sign-up failed. Please try again." };
    }
};

export async function getLoggedInUser(): Promise<User | null> {
    try {
        const supabase = await createSessionClient();
        // getUser() checks the token with Supabase; never trust getSession() on the server.
        const { data, error } = await supabase.auth.getUser();
        if (error || !data.user) return null;
        return parseStringify(await getUserInfo({ userId: data.user.id }));
    } catch {
        return null;
    }
}

export const logoutAccount = async () => {
    try {
        const supabase = await createSessionClient();
        const { data } = await supabase.auth.getUser();
        await supabase.auth.signOut();
        if (data.user) await writeAudit({ actorId: data.user.id, action: "auth.sign_out", ...(await requestMeta()) });
        return true;
    } catch {
        return null;
    }
};

export const createLinkToken = async (_user?: User) => {
    try {
        // Ignore the argument: the link token is always for the signed-in user.
        const user = await getLoggedInUser();
        if (!user) throw new Error("Not signed in");

        const response = await plaidClient.linkTokenCreate({
            user: { client_user_id: user.$id },
            client_name: `${user.firstName} ${user.lastName}`,
            products: ["auth", "transactions"] as Products[],
            language: "en",
            country_codes: ["US"] as CountryCode[],
        });

        return parseStringify({ linkToken: response.data.link_token });
    } catch (error) {
        console.log(error);
    }
};

// Links a Plaid sandbox bank account. Plaid only covers US/EU banks, so this
// stays as a demo provider until the partner bank and mobile money adapters exist.
export const exchangePublicToken = async ({ publicToken }: exchangePublicTokenProps) => {
    try {
        const user = await getLoggedInUser();
        if (!user) throw new Error("Not signed in");

        const response = await plaidClient.itemPublicTokenExchange({ public_token: publicToken });
        const accessToken = response.data.access_token;

        const accountResponse = await plaidClient.accountsGet({ access_token: accessToken });
        const accountData = accountResponse.data.accounts[0];

        const bank = await createBankAccount({
            userId: user.$id,
            kind: "bank",
            provider: "plaid_sandbox",
            displayName: accountData.official_name || accountData.name,
            maskedNumber: accountData.mask,
            externalRef: accountData.account_id,
            accessToken,
        });

        await writeAudit({
            actorId: user.$id,
            action: "account.link",
            targetType: "financial_account",
            targetId: bank.$id,
            metadata: { provider: "plaid_sandbox" },
            ...(await requestMeta()),
        });

        revalidatePath("/");
        return parseStringify({ publicTokenExchange: "complete" });
    } catch (error) {
        console.log("An error occurred while exchanging the Plaid token:", error);
    }
};
