"use server";

import { headers } from "next/headers";
import { createAdminClient, createSessionClient } from "../supabase/server";
import { getHeldTransfers, writeAudit } from "../server/data";

// Server actions for two-step sign-in (TOTP authenticator apps), devices and
// security alerts. Each one reads the user from the session.

async function sessionUser() {
    const supabase = await createSessionClient();
    const { data } = await supabase.auth.getUser();
    return { supabase, user: data.user };
}

async function meta() {
    const h = await headers();
    return { ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || null, userAgent: h.get("user-agent") };
}

export type SecurityOverview = {
    mfaEnabled: boolean;
    currentLevel: string | null;
    factors: { id: string; friendlyName: string | null; createdAt: string }[];
    devices: { id: string; label: string | null; lastSeenAt: string; firstSeenAt: string; revoked: boolean; trusted: boolean }[];
    alerts: { id: string; title: string; body: string; createdAt: string; read: boolean }[];
    heldTransfers: { id: string; amount: number; note: string | null; reason: string | null; createdAt: string }[];
};

export async function getSecurityOverview(): Promise<SecurityOverview | null> {
    const { supabase, user } = await sessionUser();
    if (!user) return null;

    const [{ data: factors }, { data: aal }, devices, alerts, held] = await Promise.all([
        supabase.auth.mfa.listFactors(),
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        createAdminClient()
            .from("devices")
            .select("id, label, last_seen_at, first_seen_at, revoked_at, trusted")
            .eq("user_id", user.id)
            .order("last_seen_at", { ascending: false }),
        createAdminClient()
            .from("alerts")
            .select("id, title, body, created_at, read_at")
            .eq("user_id", user.id)
            .order("created_at", { ascending: false })
            .limit(20),
        getHeldTransfers(user.id),
    ]);

    const totp = (factors?.totp ?? []).filter((f) => f.status === "verified");
    return {
        mfaEnabled: totp.length > 0,
        currentLevel: aal?.currentLevel ?? null,
        factors: totp.map((f) => ({ id: f.id, friendlyName: f.friendly_name ?? null, createdAt: f.created_at })),
        devices: (devices.data ?? []).map((d) => ({
            id: d.id,
            label: d.label,
            lastSeenAt: d.last_seen_at,
            firstSeenAt: d.first_seen_at,
            revoked: !!d.revoked_at,
            trusted: d.trusted,
        })),
        alerts: (alerts.data ?? []).map((a) => ({ id: a.id, title: a.title, body: a.body, createdAt: a.created_at, read: !!a.read_at })),
        heldTransfers: held.map((t) => ({
            id: t.id,
            amount: Number(t.amount_minor),
            note: t.note,
            reason: t.hold_reason,
            createdAt: t.created_at,
        })),
    };
}

/** Starts adding an authenticator app. Returns a QR code to scan. */
export async function startTotpEnrollment() {
    const { supabase, user } = await sessionUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };

    // Clear any half-finished enrollment first.
    const { data: factors } = await supabase.auth.mfa.listFactors();
    for (const f of factors?.all ?? []) {
        if (f.factor_type === "totp" && f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    }

    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` });
    if (error || !data) return { ok: false as const, error: error?.message ?? "Could not start setup." };
    return { ok: true as const, factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

/** Finishes adding an authenticator app with the 6-digit code it shows. */
export async function confirmTotpEnrollment({ factorId, code }: { factorId: string; code: string }) {
    const { supabase, user } = await sessionUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };

    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    if (error) return { ok: false as const, error: "That code didn't match. Try the newest code in your app." };

    await writeAudit({ actorId: user.id, action: "mfa.enroll", targetType: "mfa_factor", targetId: factorId, ...(await meta()) });
    await createAdminClient().from("alerts").insert({
        user_id: user.id,
        kind: "mfa_enabled",
        title: "Two-step sign-in is on",
        body: "From now on, signing in and sending money will ask for a code from your authenticator app.",
    });
    return { ok: true as const };
}

/** The second step at sign-in: checks the code from the authenticator app. */
export async function verifyMfaCode({ code }: { code: string }) {
    const { supabase, user } = await sessionUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };

    const { data: factors } = await supabase.auth.mfa.listFactors();
    const factor = (factors?.totp ?? []).find((f) => f.status === "verified");
    if (!factor) return { ok: false as const, error: "Two-step sign-in isn't set up on this account." };

    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.trim() });
    const m = await meta();
    if (error) {
        await writeAudit({ actorId: user.id, action: "mfa.verify_failed", ...m });
        return { ok: false as const, error: "That code didn't match. Try the newest code in your app." };
    }
    await writeAudit({ actorId: user.id, action: "mfa.verify", ...m });
    return { ok: true as const };
}

/** Removes an authenticator app. Needs a session that already passed two-step sign-in. */
export async function removeTotpFactor({ factorId }: { factorId: string }) {
    const { supabase, user } = await sessionUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };

    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel !== "aal2") return { ok: false as const, error: "Enter a code from your app first." };

    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) return { ok: false as const, error: "Could not remove it." };

    await writeAudit({ actorId: user.id, action: "mfa.unenroll", targetType: "mfa_factor", targetId: factorId, ...(await meta()) });
    await createAdminClient().from("alerts").insert({
        user_id: user.id,
        kind: "mfa_disabled",
        title: "Two-step sign-in was turned off",
        body: "If this wasn't you, change your password now and turn it back on.",
    });
    return { ok: true as const };
}

/** Signs out every other session of this user (phones, other browsers). */
export async function signOutOtherDevices() {
    const { supabase, user } = await sessionUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) return { ok: false as const, error: "Could not sign out other devices." };
    await writeAudit({ actorId: user.id, action: "auth.sign_out_others", ...(await meta()) });
    return { ok: true as const };
}

/** Marks a device as no longer trusted. */
export async function revokeDevice({ deviceId }: { deviceId: string }) {
    const { user } = await sessionUser();
    if (!user) return { ok: false as const, error: "Please sign in again." };
    const { error } = await createAdminClient()
        .from("devices")
        .update({ revoked_at: new Date().toISOString(), trusted: false })
        .eq("id", deviceId)
        .eq("user_id", user.id);
    if (error) return { ok: false as const, error: "Could not remove the device." };
    await writeAudit({ actorId: user.id, action: "device.revoke", targetType: "device", targetId: deviceId, ...(await meta()) });
    return { ok: true as const };
}

export async function markAlertsRead() {
    const { user } = await sessionUser();
    if (!user) return { ok: false as const };
    await createAdminClient().from("alerts").update({ read_at: new Date().toISOString() }).eq("user_id", user.id).is("read_at", null);
    return { ok: true as const };
}
