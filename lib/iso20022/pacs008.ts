// ISO 20022 pacs.008 (FI to FI customer credit transfer), version 08, as used
// by PAPSS and most instant payment schemes. This builds the message for one
// transfer. It has no imports so it can be tested on its own; the caller
// passes the amount already formatted for the currency.
//
// Before going live on PAPSS, validate the output against the scheme's own
// usage guidelines (they restrict some fields further than the base schema).

export const PACS008_VERSION = "pacs.008.001.08";

export type PartyAgent = { bic?: string; memberId?: string; name?: string };

export type Pacs008Input = {
    messageId: string;          // GrpHdr/MsgId, unique per message, max 35 chars
    endToEndId: string;         // max 35 chars, carried unchanged to the creditor
    uetr: string;               // UUID v4
    createdAt: Date;
    settlementDate: Date;
    currency: string;
    amount: string;             // decimal string, for example "5000" or "1500.50"
    debtor: { name: string; account: string; country?: string };
    creditor: { name: string; account: string; country?: string };
    debtorAgent: PartyAgent;
    creditorAgent: PartyAgent;
    remittanceInfo?: string;
    purposeCode?: string;       // ISO external purpose code, for example "SUPP" or "SALA"
};

const XML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export function xmlEscape(value: string): string {
    return value.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
}

/** Trims to the field's maximum length and removes control characters. */
function text(value: string, max: number): string {
    return xmlEscape(value.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max));
}

function isoDateTime(d: Date): string {
    return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function isoDate(d: Date): string {
    return d.toISOString().slice(0, 10);
}

function agent(tag: string, a: PartyAgent): string {
    const id = a.bic
        ? `<BICFI>${text(a.bic, 11)}</BICFI>`
        : `<ClrSysMmbId><MmbId>${text(a.memberId ?? "NOTPROVIDED", 35)}</MmbId></ClrSysMmbId>`;
    const name = a.name ? `<Nm>${text(a.name, 140)}</Nm>` : "";
    return `<${tag}><FinInstnId>${id}${name}</FinInstnId></${tag}>`;
}

function party(tag: string, p: { name: string; country?: string }): string {
    const address = p.country ? `<PstlAdr><Ctry>${text(p.country, 2)}</Ctry></PstlAdr>` : "";
    return `<${tag}><Nm>${text(p.name, 140)}</Nm>${address}</${tag}>`;
}

function account(tag: string, id: string): string {
    return `<${tag}><Id><Othr><Id>${text(id, 34)}</Id></Othr></Id></${tag}>`;
}

export function buildPacs008(input: Pacs008Input): string {
    if (!/^[A-Z]{3}$/.test(input.currency)) throw new Error("currency must be an ISO 4217 code");
    if (!/^\d+(\.\d+)?$/.test(input.amount)) throw new Error("amount must be a positive decimal string");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.uetr)) {
        throw new Error("uetr must be a UUID v4");
    }
    const amount = `<IntrBkSttlmAmt Ccy="${input.currency}">${input.amount}</IntrBkSttlmAmt>`;
    const purpose = input.purposeCode ? `<Purp><Cd>${text(input.purposeCode, 4)}</Cd></Purp>` : "";
    const remittance = input.remittanceInfo ? `<RmtInf><Ustrd>${text(input.remittanceInfo, 140)}</Ustrd></RmtInf>` : "";

    return [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:${PACS008_VERSION}">`,
        `<FIToFICstmrCdtTrf>`,
        `<GrpHdr>`,
        `<MsgId>${text(input.messageId, 35)}</MsgId>`,
        `<CreDtTm>${isoDateTime(input.createdAt)}</CreDtTm>`,
        `<NbOfTxs>1</NbOfTxs>`,
        `<SttlmInf><SttlmMtd>CLRG</SttlmMtd></SttlmInf>`,
        `</GrpHdr>`,
        `<CdtTrfTxInf>`,
        `<PmtId><InstrId>${text(input.messageId, 35)}</InstrId><EndToEndId>${text(input.endToEndId, 35)}</EndToEndId><UETR>${input.uetr.toLowerCase()}</UETR></PmtId>`,
        amount,
        `<IntrBkSttlmDt>${isoDate(input.settlementDate)}</IntrBkSttlmDt>`,
        `<ChrgBr>SLEV</ChrgBr>`,
        party("Dbtr", input.debtor),
        account("DbtrAcct", input.debtor.account),
        agent("DbtrAgt", input.debtorAgent),
        agent("CdtrAgt", input.creditorAgent),
        party("Cdtr", input.creditor),
        account("CdtrAcct", input.creditor.account),
        purpose,
        remittance,
        `</CdtTrfTxInf>`,
        `</FIToFICstmrCdtTrf>`,
        `</Document>`,
    ].join("");
}

/** A message ID of at most 35 characters: prefix, UTC date and a random part. */
export function newMessageId(prefix: string, now: Date, random: string): string {
    const stamp = now.toISOString().slice(0, 10).replace(/-/g, "");
    return `${prefix}${stamp}${random.replace(/-/g, "")}`.slice(0, 35).toUpperCase();
}
