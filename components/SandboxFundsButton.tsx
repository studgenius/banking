"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { addSandboxFunds } from "@/lib/actions/bank.actions";
import { Button } from "./ui/button";

// Shown only when SANDBOX_MODE=true: adds test money to one account.
const SandboxFundsButton = ({ accountId }: { accountId: string }) => {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    const onClick = async () => {
        setBusy(true);
        setMessage(null);
        const result = await addSandboxFunds({ accountId, amount: 50_000 });
        setBusy(false);
        if (result.ok) {
            setMessage("Added 50 000 FCFA of test funds.");
            router.refresh();
        } else {
            setMessage(result.error);
        }
    };

    return (
        <div className="flex flex-col gap-1">
            <Button variant="outline" size="sm" onClick={onClick} disabled={busy}>
                {busy ? "Adding…" : "Add 50 000 FCFA test funds"}
            </Button>
            {message && <p className="text-12 text-gray-600">{message}</p>}
        </div>
    );
};

export default SandboxFundsButton;
