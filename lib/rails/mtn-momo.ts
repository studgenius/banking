// MTN Mobile Money (MoMo Open API). Collections use "request to pay" (the
// customer approves on their phone); payouts use the Disbursement product.
// Each product has its own subscription key, API user and API key, issued on
// the MoMo developer portal (sandbox) or by MTN Cameroon (production).
//
// Our rail operation ID is sent as X-Reference-Id, so a retry can never pay
// twice: MTN answers 409 for a reference it has already seen.
import type { FetchLike, RailAdapter, RailRequest, RailResult, RailStatusQuery } from "./types.ts";
import { RailError } from "./types.ts";

export type MomoProductConfig = { subscriptionKey: string; apiUser: string; apiKey: string };
export type MomoConfig = {
    baseUrl: string;              // https://sandbox.momodeveloper.mtn.com or the production URL MTN gives you
    targetEnvironment: string;    // "sandbox" or "mtncameroon"
    currency: string;             // the sandbox only accepts EUR; production uses XAF
    collection?: MomoProductConfig;
    disbursement?: MomoProductConfig;
};

type Product = "collection" | "disbursement";

const MOMO_STATUS: Record<string, RailResult["status"]> = {
    SUCCESSFUL: "succeeded",
    FAILED: "failed",
    REJECTED: "failed",
    TIMEOUT: "failed",
    PENDING: "pending",
};

export function createMtnMomoRail(config: MomoConfig, fetchImpl: FetchLike = fetch): RailAdapter {
    const tokens = new Map<Product, { value: string; expiresAt: number }>();

    function product(p: Product): MomoProductConfig {
        const c = config[p];
        if (!c) throw new RailError(`MTN MoMo ${p} is not configured`);
        return c;
    }

    async function token(p: Product): Promise<string> {
        const cached = tokens.get(p);
        if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;
        const c = product(p);
        const res = await fetchImpl(`${config.baseUrl}/${p}/token/`, {
            method: "POST",
            headers: {
                Authorization: `Basic ${Buffer.from(`${c.apiUser}:${c.apiKey}`).toString("base64")}`,
                "Ocp-Apim-Subscription-Key": c.subscriptionKey,
            },
        });
        if (!res.ok) throw new RailError(`MTN MoMo token request failed (${res.status})`, res.status >= 500);
        const body = (await res.json()) as { access_token: string; expires_in: number };
        tokens.set(p, { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 });
        return body.access_token;
    }

    async function headers(p: Product, extra: Record<string, string> = {}) {
        return {
            Authorization: `Bearer ${await token(p)}`,
            "X-Target-Environment": config.targetEnvironment,
            "Ocp-Apim-Subscription-Key": product(p).subscriptionKey,
            ...extra,
        };
    }

    async function send(p: Product, path: string, partyKey: "payer" | "payee", req: RailRequest): Promise<RailResult> {
        const extra: Record<string, string> = { "X-Reference-Id": req.operationId, "Content-Type": "application/json" };
        if (req.callbackUrl) extra["X-Callback-Url"] = req.callbackUrl;
        const res = await fetchImpl(`${config.baseUrl}/${p}/v1_0/${path}`, {
            method: "POST",
            headers: await headers(p, extra),
            body: JSON.stringify({
                amount: req.amount,
                currency: config.currency,
                externalId: req.operationId,
                [partyKey]: { partyIdType: "MSISDN", partyId: req.msisdn.replace(/^\+/, "") },
                payerMessage: req.description.slice(0, 160),
                payeeNote: req.description.slice(0, 160),
            }),
        });
        // 202 = accepted and pending; 409 = this reference was already sent.
        if (res.status === 202 || res.status === 409) {
            return { status: "pending", externalRef: req.operationId, providerStatus: "PENDING" };
        }
        if (res.status >= 500) throw new RailError(`MTN MoMo is unavailable (${res.status})`, true);
        return { status: "failed", externalRef: req.operationId, providerStatus: `HTTP_${res.status}`, failureReason: "MTN MoMo refused the request" };
    }

    const missing: string[] = [];
    if (!config.baseUrl) missing.push("MTN_MOMO_BASE_URL");
    if (!config.collection) missing.push("MTN_MOMO_COLLECTION_SUBSCRIPTION_KEY, MTN_MOMO_COLLECTION_API_USER, MTN_MOMO_COLLECTION_API_KEY");

    return {
        provider: "mtn_cm",
        displayName: "MTN Mobile Money",
        currencies: ["XAF"],
        supports: { collection: true, payout: !!config.disbursement },
        missingConfig: () => missing,
        unavailableReason: missing.length ? "Waiting for MTN MoMo credentials" : undefined,
        requestCollection: (req) => send("collection", "requesttopay", "payer", req),
        sendPayout: (req) => send("disbursement", "transfer", "payee", req),
        async getStatus(query: RailStatusQuery) {
            const p: Product = query.direction === "collection" ? "collection" : "disbursement";
            const path = p === "collection" ? "requesttopay" : "transfer";
            const ref = query.externalRef ?? query.operationId;
            const res = await fetchImpl(`${config.baseUrl}/${p}/v1_0/${path}/${ref}`, { headers: await headers(p) });
            if (res.status === 404) return { status: "pending", externalRef: ref, providerStatus: "NOT_FOUND_YET" };
            if (!res.ok) throw new RailError(`MTN MoMo status check failed (${res.status})`, res.status >= 500);
            const body = (await res.json()) as { status?: string; reason?: string | { code?: string; message?: string }; financialTransactionId?: string };
            const providerStatus = (body.status ?? "PENDING").toUpperCase();
            const reason = typeof body.reason === "string" ? body.reason : body.reason?.code ?? body.reason?.message;
            return {
                status: MOMO_STATUS[providerStatus] ?? "pending",
                externalRef: ref,
                providerStatus,
                failureReason: MOMO_STATUS[providerStatus] === "failed" ? reason ?? providerStatus : undefined,
            };
        },
    };
}
