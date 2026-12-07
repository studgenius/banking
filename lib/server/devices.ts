// Device registry: remembers each browser or phone a user signs in from, so a
// sign-in from a new device can raise an alert and, later, a step-up.
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { createAdminClient } from "../supabase/server";
import { writeAudit } from "./data";

const DEVICE_COOKIE = "bb_device";
const ONE_YEAR = 60 * 60 * 24 * 365;

function describeUserAgent(ua: string | null): { label: string; platform: string } {
    const s = ua ?? "";
    const platform = /android/i.test(s) ? "Android" : /iphone|ipad/i.test(s) ? "iOS" : /windows/i.test(s) ? "Windows" : /mac os/i.test(s) ? "macOS" : /linux/i.test(s) ? "Linux" : "Unknown";
    const browser = /edg\//i.test(s) ? "Edge" : /chrome\//i.test(s) ? "Chrome" : /firefox\//i.test(s) ? "Firefox" : /safari\//i.test(s) ? "Safari" : "Browser";
    return { label: `${browser} on ${platform}`, platform };
}

/** Records the current device for a user after a successful sign-in. */
export async function registerDevice(userId: string, userAgent: string | null, ip: string | null) {
    try {
        const cookieStore = await cookies();
        let deviceId = cookieStore.get(DEVICE_COOKIE)?.value;
        if (!deviceId) {
            deviceId = randomBytes(24).toString("base64url");
            cookieStore.set(DEVICE_COOKIE, deviceId, {
                httpOnly: true,
                sameSite: "lax",
                secure: process.env.NODE_ENV === "production",
                path: "/",
                maxAge: ONE_YEAR,
            });
        }
        const fingerprintHash = createHash("sha256").update(deviceId).digest("hex");
        const db = createAdminClient();

        const { data: existing } = await db
            .from("devices")
            .select("id, revoked_at")
            .eq("user_id", userId)
            .eq("fingerprint_hash", fingerprintHash)
            .maybeSingle();

        if (existing) {
            await db.from("devices").update({ last_seen_at: new Date().toISOString() }).eq("id", existing.id);
            return;
        }

        const { count } = await db.from("devices").select("id", { count: "exact", head: true }).eq("user_id", userId);
        const { label, platform } = describeUserAgent(userAgent);
        const { data: device } = await db
            .from("devices")
            .insert({ user_id: userId, fingerprint_hash: fingerprintHash, label, platform, trusted: (count ?? 0) === 0 })
            .select("id")
            .single();

        // The first device is the one the account was created on; later ones raise an alert.
        if ((count ?? 0) > 0 && device) {
            const { data: riskEvent } = await db
                .from("risk_events")
                .insert({
                    user_id: userId,
                    device_id: device.id,
                    event_type: "device_change",
                    score: 40,
                    decision: "allow",
                    reasons: [{ code: "new_device", label }],
                })
                .select("id")
                .single();
            await db.from("alerts").insert({
                user_id: userId,
                kind: "new_device",
                title: "New sign-in",
                body: `Your account was opened from ${label}. If this wasn't you, change your password and sign out other devices in Security.`,
                risk_event_id: riskEvent?.id ?? null,
            });
        }
        await writeAudit({ actorId: userId, action: "device.register", targetType: "device", targetId: device?.id, ip, userAgent });
    } catch (error) {
        // Never block a sign-in because the device registry failed.
        console.error("registerDevice failed:", error);
    }
}
