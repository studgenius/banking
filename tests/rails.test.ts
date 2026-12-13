import { test } from "node:test";
import assert from "node:assert/strict";
import { createSandboxRail } from "../lib/rails/sandbox.ts";
import { createMtnMomoRail } from "../lib/rails/mtn-momo.ts";
import { createOrangeMoneyRail } from "../lib/rails/orange-money.ts";
import { guessCameroonOperator, normalizeCameroonMsisdn } from "../lib/rails/msisdn.ts";

const req = {
    operationId: "6f1c1b7e-0f2a-4b7d-9a77-1a2b3c4d5e6f",
    amountMinor: 5000,
    amount: "5000",
    currency: "XAF",
    msisdn: "+237670000001",
    description: "Test",
    callbackUrl: "https://example.test/api/rails/mtn_cm/webhook/6f1c1b7e-0f2a-4b7d-9a77-1a2b3c4d5e6f",
};

test("Cameroon numbers are normalised and operators guessed", () => {
    assert.equal(normalizeCameroonMsisdn("6 70 00 00 01"), "+237670000001");
    assert.equal(normalizeCameroonMsisdn("00237 699 00 00 01"), "+237699000001");
    assert.equal(normalizeCameroonMsisdn("237670000001"), "+237670000001");
    assert.equal(normalizeCameroonMsisdn("222 22 22 22"), null);
    assert.equal(guessCameroonOperator("670000001"), "mtn_cm");
    assert.equal(guessCameroonOperator("651000001"), "mtn_cm");
    assert.equal(guessCameroonOperator("699000001"), "orange_cm");
    assert.equal(guessCameroonOperator("656000001"), "orange_cm");
});

test("sandbox rail follows its test numbers", async () => {
    const rail = createSandboxRail(true);
    assert.deepEqual(rail.missingConfig(), []);
    assert.equal((await rail.sendPayout(req)).status, "succeeded");
    assert.equal((await rail.sendPayout({ ...req, msisdn: "+237670000000" })).status, "failed");
    assert.equal((await rail.requestCollection({ ...req, msisdn: "+237670001111" })).status, "pending");
    assert.deepEqual(createSandboxRail(false).missingConfig(), ["SANDBOX_MODE"]);
});

function fakeFetch(handler: (url: string, init: RequestInit) => { status: number; body?: unknown }) {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = async (url: string, init: RequestInit = {}) => {
        calls.push({ url, init });
        const r = handler(url, init);
        return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
    };
    return { impl, calls };
}

const momoConfig = {
    baseUrl: "https://momo.test",
    targetEnvironment: "sandbox",
    currency: "EUR",
    collection: { subscriptionKey: "sub-c", apiUser: "user-c", apiKey: "key-c" },
    disbursement: { subscriptionKey: "sub-d", apiUser: "user-d", apiKey: "key-d" },
};

test("MTN MoMo request to pay sends the reference, environment and payer", async () => {
    const f = fakeFetch((url) => (url.endsWith("/token/") ? { status: 200, body: { access_token: "tok", expires_in: 3600 } } : { status: 202 }));
    const rail = createMtnMomoRail(momoConfig, f.impl);
    const result = await rail.requestCollection(req);
    assert.equal(result.status, "pending");
    assert.equal(result.externalRef, req.operationId);

    const [tokenCall, payCall] = f.calls;
    assert.equal(tokenCall.url, "https://momo.test/collection/token/");
    const th = tokenCall.init.headers as Record<string, string>;
    assert.equal(th.Authorization, `Basic ${Buffer.from("user-c:key-c").toString("base64")}`);
    assert.equal(th["Ocp-Apim-Subscription-Key"], "sub-c");

    assert.equal(payCall.url, "https://momo.test/collection/v1_0/requesttopay");
    const h = payCall.init.headers as Record<string, string>;
    assert.equal(h["X-Reference-Id"], req.operationId);
    assert.equal(h["X-Target-Environment"], "sandbox");
    assert.equal(h["X-Callback-Url"], req.callbackUrl);
    assert.equal(h.Authorization, "Bearer tok");
    const body = JSON.parse(String(payCall.init.body));
    assert.deepEqual(body.payer, { partyIdType: "MSISDN", partyId: "237670000001" });
    assert.equal(body.amount, "5000");
    assert.equal(body.currency, "EUR");
});

test("MTN MoMo payouts use the disbursement product and statuses map", async () => {
    const f = fakeFetch((url, init) => {
        if (url.endsWith("/token/")) return { status: 200, body: { access_token: "tok-d", expires_in: 3600 } };
        if (init.method === "POST") return { status: 409 };
        return { status: 200, body: { status: "FAILED", reason: "PAYEE_NOT_FOUND" } };
    });
    const rail = createMtnMomoRail(momoConfig, f.impl);
    assert.equal((await rail.sendPayout(req)).status, "pending");
    assert.equal(f.calls[1].url, "https://momo.test/disbursement/v1_0/transfer");
    assert.deepEqual(JSON.parse(String(f.calls[1].init.body)).payee, { partyIdType: "MSISDN", partyId: "237670000001" });

    const status = await rail.getStatus({ operationId: req.operationId, direction: "payout", externalRef: req.operationId, amount: "5000" });
    assert.equal(status.status, "failed");
    assert.equal(status.failureReason, "PAYEE_NOT_FOUND");
    assert.equal(f.calls.at(-1)!.url, `https://momo.test/disbursement/v1_0/transfer/${req.operationId}`);
    // The token is cached: only one token call.
    assert.equal(f.calls.filter((c) => c.url.endsWith("/token/")).length, 1);
});

test("MTN MoMo server errors are retryable, refusals fail", async () => {
    const down = createMtnMomoRail(momoConfig, fakeFetch((url) => (url.endsWith("/token/") ? { status: 200, body: { access_token: "t", expires_in: 3600 } } : { status: 503 })).impl);
    await assert.rejects(down.requestCollection(req), (e: Error & { retryable?: boolean }) => e.retryable === true);
    const refuse = createMtnMomoRail(momoConfig, fakeFetch((url) => (url.endsWith("/token/") ? { status: 200, body: { access_token: "t", expires_in: 3600 } } : { status: 400 })).impl);
    assert.equal((await refuse.requestCollection(req)).status, "failed");
});

test("MTN MoMo without credentials reports what is missing", () => {
    const rail = createMtnMomoRail({ baseUrl: "", targetEnvironment: "sandbox", currency: "EUR" });
    assert.equal(rail.missingConfig().length, 2);
    assert.equal(rail.supports.payout, false);
});

test("Orange Money web payment returns the payment page, then confirms", async () => {
    const f = fakeFetch((url) => {
        if (url.endsWith("/oauth/v3/token")) return { status: 200, body: { access_token: "otok", expires_in: 3600 } };
        if (url.endsWith("/webpayment")) return { status: 201, body: { pay_token: "PT1", payment_url: "https://pay.orange.test/PT1", notif_token: "N1" } };
        return { status: 200, body: { status: "SUCCESS", txnid: "MP123" } };
    });
    const rail = createOrangeMoneyRail({ baseUrl: "https://orange.test", authHeader: "Basic abc", merchantKey: "mk", currency: "OUV" }, f.impl);
    const started = await rail.requestCollection({ ...req, msisdn: "+237699000001", returnUrl: "https://example.test/mobile-money" });
    assert.equal(started.status, "pending");
    assert.equal(started.redirectUrl, "https://pay.orange.test/PT1");
    const body = JSON.parse(String(f.calls[1].init.body));
    assert.equal(body.merchant_key, "mk");
    assert.equal(body.order_id, req.operationId);
    assert.equal(body.amount, 5000);
    assert.equal(body.currency, "OUV");
    assert.equal(f.calls[1].url, "https://orange.test/orange-money-webpay/cm/v1/webpayment");

    const status = await rail.getStatus({ operationId: req.operationId, direction: "collection", externalRef: "PT1", amount: "5000" });
    assert.equal(status.status, "succeeded");
    await assert.rejects(rail.sendPayout(req));
});
