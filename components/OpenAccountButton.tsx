"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { openAccount, type OpenableAccountKind } from "@/lib/actions/bank.actions";
import { Button } from "./ui/button";

const LABELS: Record<OpenableAccountKind, string> = {
    bank: "Open a current account",
    savings: "Open a savings account",
};

// Opens an XAF account for the signed-in user, then reloads the page's data.
const OpenAccountButton = ({ kind, primary = false }: { kind: OpenableAccountKind; primary?: boolean }) => {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const onClick = async () => {
        setBusy(true);
        setError(null);
        const result = await openAccount({ kind });
        setBusy(false);
        if (result.ok) router.refresh();
        else setError(result.error);
    };

    return (
        <div className="flex flex-col gap-1">
            <Button
                onClick={onClick}
                disabled={busy}
                variant={primary ? "default" : "outline"}
                className={primary ? "plaidlink-primary px-6" : undefined}
            >
                {busy ? "Opening…" : LABELS[kind]}
            </Button>
            {error && <p role="alert" className="text-12 text-red-600">{error}</p>}
        </div>
    );
};

export default OpenAccountButton;
