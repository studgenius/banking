"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
    confirmTotpEnrollment,
    markAlertsRead,
    removeTotpFactor,
    revokeDevice,
    signOutOtherDevices,
    startTotpEnrollment,
    type SecurityOverview,
} from "@/lib/actions/security.actions";
import { cancelHeldTransfer, confirmHeldTransfer } from "@/lib/actions/transaction.actions";
import { formatAmount, formatDateTime } from "@/lib/utils";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section className="flex flex-col gap-3 border-t border-gray-200 py-6">
        <h2 className="text-18 font-semibold text-gray-900">{title}</h2>
        {children}
    </section>
);

const SecurityPanel = ({ overview }: { overview: SecurityOverview }) => {
    const router = useRouter();
    const [enrollment, setEnrollment] = useState<{ factorId: string; qrCode: string; secret: string } | null>(null);
    const [code, setCode] = useState("");
    const [message, setMessage] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [heldCodes, setHeldCodes] = useState<Record<string, string>>({});

    const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, success: string) => {
        setBusy(true);
        setMessage(null);
        const result = await fn();
        setBusy(false);
        setMessage(result.ok ? success : result.error ?? "Something went wrong.");
        if (result.ok) router.refresh();
        return result.ok;
    };

    const start = async () => {
        setBusy(true);
        setMessage(null);
        const result = await startTotpEnrollment();
        setBusy(false);
        if (result.ok) setEnrollment({ factorId: result.factorId, qrCode: result.qrCode, secret: result.secret });
        else setMessage(result.error);
    };

    const confirm = async () => {
        if (!enrollment) return;
        const ok = await run(() => confirmTotpEnrollment({ factorId: enrollment.factorId, code }), "Two-step sign-in is on.");
        if (ok) {
            setEnrollment(null);
            setCode("");
        }
    };

    const unread = overview.alerts.filter((a) => !a.read).length;

    return (
        <div className="flex flex-col pt-5">
            {message && <p role="status" className="text-14 pb-2 text-gray-700">{message}</p>}

            {overview.heldTransfers.length > 0 && (
                <Section title="Transfers waiting for you">
                    <p className="text-14 text-gray-600">
                        We paused these transfers because something looked unusual. No money has left your account yet.
                        Confirm with a code from your authenticator app, or cancel.
                    </p>
                    {overview.heldTransfers.map((t) => (
                        <div key={t.id} className="flex flex-col gap-2 rounded-lg border border-gray-200 p-4">
                            <p className="text-16 font-semibold">{formatAmount(t.amount)}{t.note ? ` · ${t.note}` : ""}</p>
                            <p className="text-14 text-gray-600">Why: {t.reason}</p>
                            <p className="text-12 text-gray-500">{formatDateTime(new Date(t.createdAt)).dateTime}</p>
                            <div className="flex flex-wrap gap-3">
                                <Input inputMode="numeric" maxLength={6} placeholder="123456" value={heldCodes[t.id] ?? ""}
                                    onChange={(e) => setHeldCodes({ ...heldCodes, [t.id]: e.target.value.replace(/\D/g, "") })}
                                    className="input-class max-w-[160px]" aria-label="Authentication code" />
                                <Button disabled={busy}
                                    onClick={() => run(() => confirmHeldTransfer({ transferId: t.id, code: heldCodes[t.id] ?? "" }), "Transfer sent.")}>
                                    Confirm and send
                                </Button>
                                <Button variant="outline" disabled={busy}
                                    onClick={() => run(() => cancelHeldTransfer({ transferId: t.id }), "Transfer cancelled.")}>
                                    Cancel
                                </Button>
                            </div>
                        </div>
                    ))}
                </Section>
            )}

            <Section title="Two-step sign-in">
                {overview.mfaEnabled ? (
                    <>
                        <p className="text-14 text-gray-600">On. Signing in and sending money ask for a code from your authenticator app.</p>
                        {overview.factors.map((f) => (
                            <div key={f.id} className="flex items-center justify-between gap-4">
                                <p className="text-14">{f.friendlyName ?? "Authenticator app"} · added {formatDateTime(new Date(f.createdAt)).dateOnly}</p>
                                <Button variant="outline" size="sm" disabled={busy}
                                    onClick={() => run(() => removeTotpFactor({ factorId: f.id }), "Removed.")}>
                                    Remove
                                </Button>
                            </div>
                        ))}
                    </>
                ) : enrollment ? (
                    <div className="flex flex-col gap-3">
                        <p className="text-14 text-gray-600">
                            Scan this code with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy), then enter the 6-digit code it shows.
                        </p>
                        {/* Supabase returns the QR code as an SVG data URL. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={enrollment.qrCode} alt="QR code for your authenticator app" width={180} height={180} />
                        <p className="text-12 text-gray-600">Can&apos;t scan? Enter this key: <code>{enrollment.secret}</code></p>
                        <div className="flex gap-3">
                            <Input inputMode="numeric" maxLength={6} placeholder="123456" value={code}
                                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="input-class max-w-[160px]"
                                aria-label="Authentication code" />
                            <Button onClick={confirm} disabled={busy || code.length !== 6}>Confirm</Button>
                        </div>
                    </div>
                ) : (
                    <>
                        <p className="text-14 text-gray-600">Off. Turn it on to protect your account; it is required to send money.</p>
                        <div><Button onClick={start} disabled={busy}>Turn on two-step sign-in</Button></div>
                    </>
                )}
            </Section>

            <Section title="Devices">
                <p className="text-14 text-gray-600">Browsers and phones that have signed in to your account.</p>
                {overview.devices.map((d) => (
                    <div key={d.id} className="flex items-center justify-between gap-4">
                        <p className="text-14">
                            {d.label ?? "Unknown device"} · last used {formatDateTime(new Date(d.lastSeenAt)).dateTime}
                            {d.revoked ? " · removed" : d.trusted ? " · trusted" : ""}
                        </p>
                        {!d.revoked && (
                            <Button variant="outline" size="sm" disabled={busy}
                                onClick={() => run(() => revokeDevice({ deviceId: d.id }), "Device removed.")}>
                                Remove
                            </Button>
                        )}
                    </div>
                ))}
                <div>
                    <Button variant="outline" disabled={busy}
                        onClick={() => run(signOutOtherDevices, "Signed out everywhere else.")}>
                        Sign out all other devices
                    </Button>
                </div>
            </Section>

            <Section title={unread > 0 ? `Alerts (${unread} new)` : "Alerts"}>
                {overview.alerts.length === 0 && <p className="text-14 text-gray-600">No alerts.</p>}
                {overview.alerts.map((a) => (
                    <div key={a.id} className="flex flex-col">
                        <p className={`text-14 ${a.read ? "text-gray-700" : "font-semibold text-gray-900"}`}>{a.title}</p>
                        <p className="text-14 text-gray-600">{a.body}</p>
                        <p className="text-12 text-gray-500">{formatDateTime(new Date(a.createdAt)).dateTime}</p>
                    </div>
                ))}
                {unread > 0 && (
                    <div><Button variant="outline" size="sm" disabled={busy} onClick={() => run(markAlertsRead, "Marked as read.")}>Mark all as read</Button></div>
                )}
            </Section>
        </div>
    );
};

export default SecurityPanel;
