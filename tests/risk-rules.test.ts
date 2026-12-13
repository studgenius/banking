// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateRules } from "../lib/risk-rules.ts";

const base = {
    amount: 10_000,
    balance: 100_000,
    recentOutCount: 0,
    recentOutTotal: 0,
    avgOutLast30Days: 10_000,
    outCountLast30Days: 10,
    device: { ageHours: 500, trusted: true, revoked: false },
    sentToRecipientBefore: true,
    distinctInboundSenders24h: 0,
    failedMfaRecent: 0,
};

test("a normal transfer is allowed", () => {
    const r = evaluateRules(base);
    assert.equal(r.decision, "allow");
    assert.equal(r.reasons.length, 0);
});

test("too many transfers in an hour are held", () => {
    const r = evaluateRules({ ...base, recentOutCount: 5 });
    assert.equal(r.decision, "hold");
    assert.ok(r.reasons.some((x) => x.code === "velocity_count"));
});

test("more than 500 000 FCFA in an hour is held", () => {
    const r = evaluateRules({ ...base, balance: 1_000_000, recentOutTotal: 450_000, amount: 60_000 });
    assert.equal(r.decision, "hold");
    assert.ok(r.reasons.some((x) => x.code === "velocity_amount"));
});

test("an amount far above the usual is held", () => {
    const r = evaluateRules({ ...base, balance: 1_000_000, amount: 250_000 });
    assert.ok(r.reasons.some((x) => x.code === "large_amount"));
    assert.equal(r.decision, "hold");
});

test("the large-amount floor applies when there is little history", () => {
    const r = evaluateRules({ ...base, avgOutLast30Days: null, outCountLast30Days: 0, amount: 150_000, balance: 500_000 });
    assert.ok(!r.reasons.some((x) => x.code === "large_amount"));
});

test("a large transfer from a brand-new device is held", () => {
    const r = evaluateRules({ ...base, amount: 60_000, device: { ageHours: 2, trusted: false, revoked: false } });
    assert.ok(r.reasons.some((x) => x.code === "new_device"));
    assert.equal(r.decision, "hold");
});

test("a removed device is blocked", () => {
    const r = evaluateRules({ ...base, device: { ageHours: 500, trusted: false, revoked: true } });
    assert.equal(r.decision, "block");
});

test("a new recipient alone only asks for a step-up", () => {
    const r = evaluateRules({ ...base, amount: 120_000, balance: 500_000, sentToRecipientBefore: false, avgOutLast30Days: 100_000 });
    assert.equal(r.decision, "step_up");
});

test("several small signals together become a hold", () => {
    const r = evaluateRules({
        ...base, amount: 120_000, balance: 500_000, sentToRecipientBefore: false, avgOutLast30Days: 100_000,
        recentOutTotal: 400_000,
    });
    assert.equal(r.decision, "hold");
});

test("money in from many senders then drained out freezes the account", () => {
    const r = evaluateRules({ ...base, amount: 90_000, balance: 100_000, distinctInboundSenders24h: 4, sentToRecipientBefore: true });
    assert.equal(r.decision, "freeze");
    assert.ok(r.reasons.some((x) => x.code === "mule_pattern"));
});

test("many wrong two-step codes block the transfer", () => {
    const r = evaluateRules({ ...base, failedMfaRecent: 5 });
    assert.equal(r.decision, "block");
});

test("score is capped at 100", () => {
    const r = evaluateRules({
        ...base, failedMfaRecent: 9, recentOutCount: 9, recentOutTotal: 900_000, amount: 900_000, balance: 950_000,
        distinctInboundSenders24h: 5, sentToRecipientBefore: false, device: { ageHours: 1, trusted: false, revoked: true },
    });
    assert.equal(r.score, 100);
    assert.equal(r.decision, "block");
});
