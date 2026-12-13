// Rails that need a partner bank's connection before they can carry money.
// They are listed so the UI and the ledger already know about them, and so
// the ISO 20022 messages (pacs.008) are produced from day one.
import type { RailAdapter, RailProvider } from "./types.ts";
import { RailError } from "./types.ts";

export function createUnavailableRail(provider: RailProvider, displayName: string, reason: string, currencies: string[]): RailAdapter {
    const refuse = async () => {
        throw new RailError(`${displayName}: ${reason}`);
    };
    return {
        provider,
        displayName,
        currencies,
        supports: { collection: false, payout: false },
        missingConfig: () => ["partner connection"],
        unavailableReason: reason,
        requestCollection: refuse,
        sendPayout: refuse,
        getStatus: refuse,
    };
}
