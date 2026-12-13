import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPacs008, newMessageId } from "../lib/iso20022/pacs008.ts";

const base = {
    messageId: "BSB20261213ABC",
    endToEndId: "E2E-1",
    uetr: "3f2b8c1e-1d2a-4c3b-9a8e-0f1e2d3c4b5a",
    createdAt: new Date("2026-12-13T10:00:00.123Z"),
    settlementDate: new Date("2026-12-13T10:00:00Z"),
    currency: "XAF",
    amount: "5000",
    debtor: { name: "Amina Njoya", account: "abc123", country: "CM" },
    creditor: { name: "Paul <Biya> & Co", account: "+237670000001" },
    debtorAgent: { memberId: "BISSOBESSE", name: "Bissobesse" },
    creditorAgent: { bic: "AFRICMCX" },
    remittanceInfo: "Loyer décembre",
};

test("builds a pacs.008.001.08 document with the key fields", () => {
    const xml = buildPacs008(base);
    assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08">/);
    assert.match(xml, /<MsgId>BSB20261213ABC<\/MsgId>/);
    assert.match(xml, /<CreDtTm>2026-12-13T10:00:00Z<\/CreDtTm>/);
    assert.match(xml, /<NbOfTxs>1<\/NbOfTxs>/);
    assert.match(xml, /<IntrBkSttlmAmt Ccy="XAF">5000<\/IntrBkSttlmAmt>/);
    assert.match(xml, /<UETR>3f2b8c1e-1d2a-4c3b-9a8e-0f1e2d3c4b5a<\/UETR>/);
    assert.match(xml, /<CdtrAgt><FinInstnId><BICFI>AFRICMCX<\/BICFI><\/FinInstnId><\/CdtrAgt>/);
    assert.match(xml, /<DbtrAgt><FinInstnId><ClrSysMmbId><MmbId>BISSOBESSE<\/MmbId><\/ClrSysMmbId>/);
    assert.match(xml, /<Ustrd>Loyer décembre<\/Ustrd>/);
});

test("escapes XML special characters", () => {
    const xml = buildPacs008(base);
    assert.match(xml, /<Nm>Paul &lt;Biya&gt; &amp; Co<\/Nm>/);
    assert.ok(!xml.includes("<Biya>"));
});

test("rejects bad amounts, currencies and UETRs", () => {
    assert.throws(() => buildPacs008({ ...base, amount: "-5" }));
    assert.throws(() => buildPacs008({ ...base, currency: "xaf" }));
    assert.throws(() => buildPacs008({ ...base, uetr: "not-a-uuid" }));
});

test("message IDs are at most 35 characters", () => {
    const id = newMessageId("BSB", new Date("2026-12-13T00:00:00Z"), "3f2b8c1e-1d2a-4c3b-9a8e-0f1e2d3c4b5a");
    assert.ok(id.length <= 35);
    assert.ok(id.startsWith("BSB20261213"));
});
