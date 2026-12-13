"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { freezeMyAccount, unfreezeMyAccount } from "@/lib/actions/transaction.actions";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

// Freeze an account instantly (lost phone, suspicious activity); unfreezing
// needs a fresh code from the authenticator app.
const AccountFreezeControl = ({ accountId, frozen }: { accountId: string; frozen: boolean }) => {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [code, setCode] = useState("");
    const [message, setMessage] = useState<string | null>(null);

    const act = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
        setBusy(true);
        setMessage(null);
        const result = await fn();
        setBusy(false);
        if (result.ok) {
            setCode("");
            router.refresh();
        } else {
            setMessage(result.error ?? "Something went wrong.");
        }
    };

    return (
        <div className="flex flex-col gap-1">
            {frozen ? (
                <>
                    <p className="text-12 font-semibold text-red-600">Frozen: no money can leave this account.</p>
                    <div className="flex gap-2">
                        <Input inputMode="numeric" maxLength={6} placeholder="Code" value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                            className="input-class max-w-[110px]" aria-label="Authentication code" />
                        <Button variant="outline" size="sm" disabled={busy}
                            onClick={() => act(() => unfreezeMyAccount({ accountId, code }))}>
                            Unfreeze
                        </Button>
                    </div>
                </>
            ) : (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => act(() => freezeMyAccount({ accountId }))}>
                    Freeze account
                </Button>
            )}
            {message && <p className="text-12 text-gray-600">{message}</p>}
        </div>
    );
};

export default AccountFreezeControl;
