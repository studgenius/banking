"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { verifyMfaCode } from "@/lib/actions/security.actions";
import { logoutAccount } from "@/lib/actions/user.actions";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

// Second step of sign-in: the 6-digit code from the user's authenticator app.
const MfaVerifyForm = () => {
    const router = useRouter();
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const onSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const result = await verifyMfaCode({ code });
        setBusy(false);
        if (result.ok) {
            router.push("/");
            router.refresh();
        } else {
            setError(result.error);
        }
    };

    const cancel = async () => {
        await logoutAccount();
        router.push("/sign-in");
    };

    return (
        <section className="auth-form">
            <header className="flex flex-col gap-1 md:gap-3">
                <h1 className="text-24 lg:text-36 font-semibold text-gray-900">Two-step sign-in</h1>
                <p className="text-16 font-normal text-gray-600">Enter the 6-digit code from your authenticator app.</p>
            </header>
            <form onSubmit={onSubmit} className="flex flex-col gap-6">
                <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    placeholder="123456"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                    className="input-class text-center tracking-[0.5em]"
                    aria-label="Authentication code"
                    autoFocus
                />
                {error && <p role="alert" className="text-14 text-red-600">{error}</p>}
                <Button type="submit" className="form-btn" disabled={busy || code.length !== 6}>
                    {busy ? "Checking…" : "Continue"}
                </Button>
                <button type="button" onClick={cancel} className="form-link text-14">
                    Use another account
                </button>
            </form>
        </section>
    );
};

export default MfaVerifyForm;
