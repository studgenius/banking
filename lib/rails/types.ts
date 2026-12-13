// One interface for every outside payment rail. Each provider (MTN MoMo,
// Orange Money, GIMACPAY, PAPSS, the sandbox) is an adapter behind it, so the
// ledger, risk checks and UI never depend on one provider's API.
//
// Flow: the server records a pending rail operation in the ledger first (so a
// crash never loses money), then calls the adapter. The adapter answers
// pending, succeeded or failed. Pending operations are settled later by
// getStatus, from a webhook or a refresh. Webhook bodies are never trusted on
// their own: they only trigger a status check with the provider.

export type RailProvider = "mtn_cm" | "orange_cm" | "gimacpay" | "papss" | "sandbox";
export type RailDirection = "collection" | "payout";
export type RailStatus = "pending" | "succeeded" | "failed";

export type RailResult = {
    status: RailStatus;
    externalRef?: string;
    providerStatus?: string;
    failureReason?: string;
    /** Set when the payer must approve on the provider's own page. */
    redirectUrl?: string;
};

export type RailRequest = {
    /** Our rail operation ID (a UUID). Adapters reuse it as their idempotency key. */
    operationId: string;
    amountMinor: number;
    /** The same amount as a decimal string in the currency's units. */
    amount: string;
    currency: string;
    /** The customer's phone number in E.164 form (+2376...). */
    msisdn: string;
    description: string;
    callbackUrl?: string;
    returnUrl?: string;
};

export type RailStatusQuery = {
    operationId: string;
    direction: RailDirection;
    externalRef: string | null;
    amount: string;
};

export interface RailAdapter {
    provider: RailProvider;
    displayName: string;
    currencies: string[];
    supports: { collection: boolean; payout: boolean };
    /** Environment variables this adapter still needs; empty when ready. */
    missingConfig(): string[];
    /** A short reason shown when the rail can't be used yet. */
    unavailableReason?: string;
    requestCollection(req: RailRequest): Promise<RailResult>;
    sendPayout(req: RailRequest): Promise<RailResult>;
    getStatus(query: RailStatusQuery): Promise<RailResult>;
}

export class RailError extends Error {
    readonly retryable: boolean;
    constructor(message: string, retryable = false) {
        super(message);
        this.retryable = retryable;
    }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
