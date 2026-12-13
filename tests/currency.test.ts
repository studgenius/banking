import { test } from "node:test";
import assert from "node:assert/strict";
import { decimalStringToMinor, minorToDecimalString, minorUnits } from "../lib/currency.ts";

test("XAF has no minor unit", () => {
    assert.equal(minorUnits("XAF"), 0);
    assert.equal(minorToDecimalString(5000, "XAF"), "5000");
    assert.equal(decimalStringToMinor("5000", "XAF"), 5000);
    assert.throws(() => decimalStringToMinor("5000.5", "XAF"));
});

test("two-decimal currencies round-trip without floating point", () => {
    assert.equal(minorToDecimalString(150050, "NGN"), "1500.50");
    assert.equal(minorToDecimalString(5, "KES"), "0.05");
    assert.equal(minorToDecimalString(-5, "KES"), "-0.05");
    assert.equal(decimalStringToMinor("1500,5", "NGN"), 150050);
    assert.equal(decimalStringToMinor("0.07", "JMD"), 7);
});

test("unknown currencies are refused", () => {
    assert.throws(() => minorUnits("ABC"));
});
