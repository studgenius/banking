// Orange Money Cameroon, through the Orange Developer "Orange Money Web
// Payment" API. The customer is sent to Orange's payment page (redirectUrl)
// and approves with their PIN; we then confirm with a status call. Payouts
// (cash out to a wallet) need Orange Cameroon's merchant API, which is
// granted under a merchant contract, so they are not offered yet.
//
// Check paths and field names against the documentation that comes with your
// merchant account: Orange issues them per country.
import type { FetchLike, RailAdapter, RailRequest, RailResult, RailStatusQuery } from "./types.ts";
import { RailError } from "./types.ts";

export type OrangeConfig = {
    baseUrl: string;              // https://api.orange.com
    authHeader: string;           // "Basic ..." from the Orange Developer dashboard
    merchantKey: string;
    currency: string;             // "OUV" on the test environment, "XAF" in production
    returnUrl?: string;
    cancelUrl?: string;
};

const ORANGE_STATUS: Record<string, RailResult["status"]> = {
    SUCCESS: "succeeded",
    SUCCESSFUL: "succeeded",
    FAILED: "failed",
    EXPIRED: "failed",
    INITIATED: "pending",
    PENDING: "pending",
};

export function createOrangeMoneyRail(config: OrangeConfig, fetchImpl: FetchLike = fetch): RailAdapter {
    let cached: { value: string; expiresAt: number } | null = null;
    const api = `${config.baseUrl}/orange-money-webpay/cm/v1`;

    async function token(): Promise<string> {
        if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;
        const res = await fetchImpl(`${config.baseUrl}/oauth/v3/token`, {
            method: "POST",
            headers: { Authorization: config.authHeader, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
            body: "grant_type=client_credentials",
        });
        if (!res.ok) throw new RailError(`Orange token request failed (${res.status})`, res.status >= 500);
        const body = (await res.json()) as { access_token: string; expires_in: number };
        cached = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
        return body.access_token;
    }

    const missing: string[] = [];
    if (!config.authHeader) missing.push("ORANGE_MONEY_AUTH_HEADER");
    if (!config.merchantKey) missing.push("ORANGE_MONEY_MERCHANT_KEY");

    return {
        provider: "orange_cm",
        displayName: "Orange Money",
        currencies: ["XAF"],
        supports: { collection: true, payout: false },
        missingConfig: () => missing,
        unavailableReason: missing.length ? "Waiting for Orange Money credentials" : undefined,
        async requestCollection(req: RailRequest) {
            const res = await fetchImpl(`${api}/webpayment`, {
                method: "POST",
                headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({
                    merchant_key: config.merchantKey,
                    currency: config.currency,
                    order_id: req.operationId,
                    amount: Number(req.amount),
                    return_url: req.returnUrl ?? config.returnUrl,
                    cancel_url: config.cancelUrl ?? req.returnUrl ?? config.returnUrl,
                    notif_url: req.callbackUrl,
                    lang: "fr",
                    reference: req.description.slice(0, 30),
                }),
            });
            if (res.status >= 500) throw new RailError(`Orange Money is unavailable (${res.status})`, true);
            if (!res.ok) {
                return { status: "failed", providerStatus: `HTTP_${res.status}`, failureReason: "Orange Money refused the request" };
            }
            const body = (await res.json()) as { pay_token?: string; payment_url?: string };
            if (!body.pay_token || !body.payment_url) {
                return { status: "failed", providerStatus: "NO_PAY_TOKEN", failureReason: "Orange Money did not return a payment page" };
            }
            return { status: "pending", externalRef: body.pay_token, redirectUrl: body.payment_url, providerStatus: "INITIATED" };
        },
        async sendPayout() {
            throw new RailError("Orange Money payouts need the Orange Cameroon merchant API");
        },
        async getStatus(query: RailStatusQuery) {
            if (!query.externalRef) return { status: "failed", providerStatus: "NO_PAY_TOKEN", failureReason: "Payment was never started" };
            const res = await fetchImpl(`${api}/transactionstatus`, {
                method: "POST",
                headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ order_id: query.operationId, amount: Number(query.amount), pay_token: query.externalRef }),
            });
            if (!res.ok) throw new RailError(`Orange status check failed (${res.status})`, res.status >= 500);
            const body = (await res.json()) as { status?: string; txnid?: string };
            const providerStatus = (body.status ?? "PENDING").toUpperCase();
            const status = ORANGE_STATUS[providerStatus] ?? "pending";
            return {
                status,
                externalRef: query.externalRef,
                providerStatus,
                failureReason: status === "failed" ? providerStatus : undefined,
            };
        },
    };
}
