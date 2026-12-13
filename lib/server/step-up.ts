// Two-step checks shared by every action that moves money out. Server only.
import { createSessionClient } from "../supabase/server";
import { demoAccountsEnabled } from "./demo";

/** True for demo users while demo accounts are on; they may skip two-step codes. */
export async function isSandboxDemoUser() {
    if (!demoAccountsEnabled()) return false;
    const supabase = await createSessionClient();
    const { data } = await supabase.auth.getUser();
    return data.user?.app_metadata?.demo === true;
}

/** True when this session passed two-step sign-in (or is a sandbox demo user). */
export async function hasStrongSession() {
    const supabase = await createSessionClient();
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel === "aal2") return true;
    return isSandboxDemoUser();
}

/** Checks a fresh code from the user's authenticator app. */
export async function verifyFreshCode(code: string): Promise<boolean> {
    if (await isSandboxDemoUser()) return true;
    const supabase = await createSessionClient();
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const factor = (factors?.totp ?? []).find((f) => f.status === "verified");
    if (!factor) return false;
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: (code ?? "").trim() });
    return !error;
}
