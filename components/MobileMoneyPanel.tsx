"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import {
    refreshMyRailOperation,
    sendToMobileMoney,
    topUpFromMobileMoney,
    type getMobileMoneyOverview,
} from "@/lib/actions/rail.actions";
import { guessCameroonOperator } from "@/lib/rails/msisdn";
import { formatAmount } from "@/lib/utils";
import { Button } from "./ui/button";

type Overview = NonNullable<Awaited<ReturnType<typeof getMobileMoneyOverview>>>;
type Mode = "in" | "out";

const STATUS_LABEL: Record<string, string> = { pending: "Waiting", succeeded: "Done", failed: "Failed" };

const inputClass = "w-full rounded-lg border border-gray-300 px-3 py-2 text-14 focus:outline-none focus:ring-2 focus:ring-blue-500";

const MobileMoneyPanel = ({ overview }: { overview: Overview }) => {
    const router = useRouter();
    const [mode, setMode] = useState<Mode>("in");
    const activeAccounts = overview.accounts.filter((a) => a.status === "active");
    const [accountId, setAccountId] = useState(activeAccounts[0]?.id ?? "");
    const [phone, setPhone] = useState("");
    const [amount, setAmount] = useState("");
    const [code, setCode] = useState("");
    const [needsCode, setNeedsCode] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ text: string; error: boolean; link?: string } | null>(null);
    const idempotencyKey = useRef<string>(crypto.randomUUID());

    const usable = overview.rails.filter((r) => (mode === "in" ? r.canAddMoney : r.canSendMoney));
    const guessed = guessCameroonOperator(phone);
    const [provider, setProvider] = useState<string>("");
    const chosen = useMemo(() => {
        if (provider && usable.some((r) => r.provider === provider)) return provider;
        if (guessed && usable.some((r) => r.provider === guessed)) return guessed;
        return usable[0]?.provider ?? "";
    }, [provider, guessed, usable]);

    const reset = () => {
        idempotencyKey.current = crypto.randomUUID();
        setNeedsCode(false);
        setCode("");
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setMessage(null);
        const args = { accountId, provider: chosen, amount, phone, idempotencyKey: idempotencyKey.current };
        const result = mode === "in" ? await topUpFromMobileMoney(args) : await sendToMobileMoney({ ...args, code: code || undefined });
        setBusy(false);
        if (result.ok) {
            setMessage({ text: result.message, error: result.operation.status === "failed", link: result.operation.redirectUrl ?? undefined });
            setAmount("");
            reset();
            router.refresh();
        } else {
            setNeedsCode(!!result.needsCode);
            setMessage({ text: result.error, error: true });
        }
    };

    const refresh = async (operationId: string) => {
        const result = await refreshMyRailOperation({ operationId });
        setMessage(result.ok ? { text: result.message, error: false } : { text: result.error, error: true });
        router.refresh();
    };

    return (
        <div className="flex flex-col gap-8 pt-6">
            <div className="flex gap-2" role="tablist">
                {(["in", "out"] as Mode[]).map((m) => (
                    <Button key={m} type="button" variant={mode === m ? "default" : "outline"}
                        className={mode === m ? "bg-bank-gradient text-white" : ""}
                        onClick={() => { setMode(m); setMessage(null); reset(); }}>
                        {m === "in" ? "Add money" : "Send to a wallet"}
                    </Button>
                ))}
            </div>

            {activeAccounts.length === 0 ? (
                <p className="text-14 text-gray-600">You need an active account first. Add one on My Banks.</p>
            ) : usable.length === 0 ? (
                <p className="text-14 text-gray-600">
                    No mobile money provider is connected yet for this. {overview.rails.filter((r) => r.provider !== "sandbox").map((r) => `${r.displayName}: ${r.note ?? "not available"}`).join(". ")}.
                </p>
            ) : (
                <form onSubmit={submit} className="flex max-w-xl flex-col gap-4">
                    <label className="flex flex-col gap-1 text-14 font-medium text-gray-700">
                        {mode === "in" ? "Add to account" : "Send from account"}
                        <select className={inputClass} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                            {activeAccounts.map((a) => (
                                <option key={a.id} value={a.id}>{a.name} ({formatAmount(a.balance)})</option>
                            ))}
                        </select>
                    </label>
                    <label className="flex flex-col gap-1 text-14 font-medium text-gray-700">
                        {mode === "in" ? "Your mobile money number" : "Recipient's mobile money number"}
                        <input className={inputClass} inputMode="tel" placeholder="6 70 00 00 00" value={phone}
                            onChange={(e) => setPhone(e.target.value)} required />
                    </label>
                    <label className="flex flex-col gap-1 text-14 font-medium text-gray-700">
                        Provider
                        <select className={inputClass} value={chosen} onChange={(e) => setProvider(e.target.value)}>
                            {usable.map((r) => <option key={r.provider} value={r.provider}>{r.displayName}</option>)}
                        </select>
                    </label>
                    <label className="flex flex-col gap-1 text-14 font-medium text-gray-700">
                        Amount (FCFA)
                        <input className={inputClass} inputMode="numeric" placeholder="5000" value={amount}
                            onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))} required />
                    </label>
                    {needsCode && (
                        <label className="flex flex-col gap-1 text-14 font-medium text-gray-700">
                            Code from your authenticator app
                            <input className={inputClass} inputMode="numeric" autoComplete="one-time-code" value={code}
                                onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))} />
                        </label>
                    )}
                    {chosen === "sandbox" && (
                        <p className="text-12 text-gray-500">
                            Test numbers: ending in 0000 fails, ending in 1111 waits until you refresh, anything else succeeds at once. No real money moves.
                        </p>
                    )}
                    <Button type="submit" disabled={busy || !accountId || !chosen} className="payment-transfer_btn">
                        {busy ? "Working…" : mode === "in" ? "Add money" : "Send money"}
                    </Button>
                </form>
            )}

            {message && (
                <p className={`text-14 ${message.error ? "text-red-600" : "text-green-700"}`}>
                    {message.text}{" "}
                    {message.link && <a className="underline" href={message.link}>Open the payment page</a>}
                </p>
            )}

            <div className="flex flex-col gap-3">
                <h2 className="text-18 font-semibold text-gray-900">Recent mobile money activity</h2>
                {overview.operations.length === 0 ? (
                    <p className="text-14 text-gray-600">Nothing yet.</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-gray-200 rounded-lg border border-gray-200">
                        {overview.operations.map((op) => (
                            <li key={op.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-14">
                                <span>
                                    {op.direction === "collection" ? "Added from" : "Sent to"} {op.counterparty}
                                    <span className="text-gray-500"> · {overview.rails.find((r) => r.provider === op.provider)?.displayName ?? op.provider}</span>
                                </span>
                                <span className="font-semibold">{formatAmount(op.amountMinor, op.currency)}</span>
                                <span className={op.status === "failed" ? "text-red-600" : op.status === "succeeded" ? "text-green-700" : "text-amber-600"}>
                                    {STATUS_LABEL[op.status]}{op.status === "failed" && op.failureReason ? `: ${op.failureReason}` : ""}
                                </span>
                                {op.status === "pending" && (
                                    <Button type="button" variant="outline" size="sm" onClick={() => refresh(op.id)}>Check status</Button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
};

export default MobileMoneyPanel;
