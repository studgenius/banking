"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { signInAsDemo } from "@/lib/actions/user.actions";
import { Button } from "./ui/button";

// Shown on the sign-in page of sandbox previews only (SANDBOX_MODE=true and
// not Vercel production). One click creates the demo user if needed and signs in.
const DemoAccounts = ({ personas, password }: { personas: DemoPersonaSummary[]; password: string }) => {
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    if (personas.length === 0) return null;

    const onClick = async (id: string) => {
        setBusy(id);
        setError(null);
        const result = await signInAsDemo({ personaId: id });
        if (result.ok) {
            router.push("/");
        } else {
            setBusy(null);
            setError(result.error);
        }
    };

    return (
        <aside className="flex w-full max-w-[420px] flex-col gap-3 rounded-lg border border-dashed border-gray-300 p-4">
            <div>
                <p className="text-14 font-semibold text-gray-900">Sandbox demo accounts</p>
                <p className="text-12 text-gray-600">
                    Test money only. Password for all: <code>{password}</code>
                </p>
            </div>
            <div className="flex flex-col gap-2">
                {personas.map((p) => (
                    <Button key={p.id} variant="outline" disabled={busy !== null} onClick={() => onClick(p.id)}
                        className="justify-between">
                        <span>{busy === p.id ? "Signing in…" : `${p.name} (${p.city})`}</span>
                        <span className="text-12 text-gray-500">{p.email}</span>
                    </Button>
                ))}
            </div>
            {error && <p role="alert" className="text-12 text-red-600">{error}</p>}
        </aside>
    );
};

export default DemoAccounts;
