// Runs payments through the outside rails. Server only, and these functions
// do not check who is calling: server actions check the session first.
//
// Order of work for every operation:
//   1. The ledger records it (start_rail_payout moves the money to "in flight"
//      at once, so it cannot be spent twice).
//   2. The adapter calls the provider.
//   3. A final answer settles it (complete_rail_operation): a failed payout
//      gives the money back. A pending answer is settled later by a webhook
//      or a refresh, which always asks the provider again.
import { randomUUID } from "node:crypto";
import { createAdminClient } from "../supabase/server";
import { getRail, RailError, railReady, type RailDirection, type RailProvider, type RailResult } from "../rails";
import { minorToDecimalString } from "../currency";
import { buildPacs008, newMessageId, PACS008_VERSION } from "../iso20022/pacs008";
import { LedgerError } from "./data";

export type RailOperation = {
    id: string;
    direction: RailDirection;
    provider: RailProvider;
    accountId: string;
    userId: string;
    amountMinor: number;
    currency: string;
    counterparty: string;
    status: "pending" | "succeeded" | "failed";
    externalRef: string | null;
    providerStatus: string | null;
    failureReason: string | null;
    redirectUrl: string | null;
    transferId: string;
    createdAt: string;
};

type OperationRow = {
    id: string;
    direction: RailDirection;
    provider: RailProvider;
    account_id: string;
    user_id: string;
    amount_minor: number | string;
    currency: string;
    counterparty: string;
    status: RailOperation["status"];
    external_ref: string | null;
    provider_status: string | null;
    failure_reason: string | null;
    redirect_url: string | null;
    transfer_id: string;
    created_at: string;
};

const OP_COLUMNS =
    "id, direction, provider, account_id, user_id, amount_minor, currency, counterparty, status, external_ref, provider_status, failure_reason, redirect_url, transfer_id, created_at";

function toOperation(r: OperationRow): RailOperation {
    return {
        id: r.id,
        direction: r.direction,
        provider: r.provider,
        accountId: r.account_id,
        userId: r.user_id,
        amountMinor: Number(r.amount_minor),
        currency: r.currency,
        counterparty: r.counterparty,
        status: r.status,
        externalRef: r.external_ref,
        providerStatus: r.provider_status,
        failureReason: r.failure_reason,
        redirectUrl: r.redirect_url,
        transferId: r.transfer_id,
        createdAt: r.created_at,
    };
}

/** The public URL of this deployment, for provider callbacks and return pages. */
function appBaseUrl(): string | null {
    const explicit = process.env.APP_URL?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim();
    if (explicit) return explicit.replace(/\/$/, "");
    const vercel = process.env.VERCEL_ENV === "production"
        ? process.env.VERCEL_PROJECT_PRODUCTION_URL
        : process.env.VERCEL_URL;
    return vercel ? `https://${vercel}` : null;
}

export async function getRailOperation(id: string): Promise<RailOperation | null> {
    const { data, error } = await createAdminClient().from("rail_operations").select(OP_COLUMNS).eq("id", id).maybeSingle();
    if (error) throw new Error(`getRailOperation: ${error.message}`);
    return data ? toOperation(data as OperationRow) : null;
}

export async function listRailOperations(userId: string, limit = 20): Promise<RailOperation[]> {
    const { data, error } = await createAdminClient()
        .from("rail_operations")
        .select(OP_COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(limit);
    if (error) throw new Error(`listRailOperations: ${error.message}`);
    return (data ?? []).map((r) => toOperation(r as OperationRow));
}

/** Saves the provider's answer: settles the ledger if final, otherwise notes the reference. */
async function applyResult(op: RailOperation, result: RailResult): Promise<RailOperation> {
    const db = createAdminClient();
    if (result.status === "pending") {
        const { error } = await db
            .from("rail_operations")
            .update({
                external_ref: result.externalRef ?? op.externalRef,
                provider_status: result.providerStatus ?? op.providerStatus,
                redirect_url: result.redirectUrl ?? op.redirectUrl,
            })
            .eq("id", op.id)
            .eq("status", "pending");
        if (error) throw new Error(`rail_operations update: ${error.message}`);
    } else {
        const { error } = await db.rpc("complete_rail_operation", {
            p_operation: op.id,
            p_succeeded: result.status === "succeeded",
            p_external_ref: result.externalRef ?? null,
            p_provider_status: result.providerStatus ?? null,
            p_failure_reason: result.failureReason ?? null,
        });
        if (error) throw new LedgerError(error.message);
    }
    return (await getRailOperation(op.id)) ?? op;
}

function requestFor(op: RailOperation, description: string) {
    const base = appBaseUrl();
    return {
        operationId: op.id,
        amountMinor: op.amountMinor,
        amount: minorToDecimalString(op.amountMinor, op.currency),
        currency: op.currency,
        msisdn: op.counterparty,
        description,
        callbackUrl: base ? `${base}/api/rails/${op.provider}/webhook/${op.id}` : undefined,
        returnUrl: base ? `${base}/mobile-money?op=${op.id}` : undefined,
    };
}

/** Calls the provider. A provider outage leaves the operation pending for a later refresh. */
async function dispatch(op: RailOperation, call: () => Promise<RailResult>): Promise<RailOperation> {
    let result: RailResult;
    try {
        result = await call();
    } catch (e) {
        if (e instanceof RailError && !e.retryable) {
            result = { status: "failed", providerStatus: "REFUSED", failureReason: e.message };
        } else {
            console.error(`rail ${op.provider} call failed, left pending:`, e);
            return op;
        }
    }
    return applyResult(op, result);
}

function readyRail(provider: string, direction: RailDirection) {
    const rail = getRail(provider);
    if (!rail || !railReady(rail)) throw new RailError(rail?.unavailableReason ?? "This payment method isn't available.");
    if (direction === "payout" ? !rail.supports.payout : !rail.supports.collection) {
        throw new RailError(direction === "payout" ? `${rail.displayName} can't receive payouts yet.` : `${rail.displayName} can't be used to add money yet.`);
    }
    return rail;
}

export async function startRailPayout(args: {
    userId: string;
    accountId: string;
    provider: RailProvider;
    amountMinor: number;
    msisdn: string;
    note?: string;
    idempotencyKey: string;
}): Promise<RailOperation> {
    const rail = readyRail(args.provider, "payout");
    const { data, error } = await createAdminClient().rpc("start_rail_payout", {
        p_from_account: args.accountId,
        p_provider: args.provider,
        p_amount_minor: args.amountMinor,
        p_counterparty: args.msisdn,
        p_idempotency_key: args.idempotencyKey,
        p_created_by: args.userId,
        p_note: args.note ?? null,
    });
    if (error) throw new LedgerError(error.message);
    const op = await getRailOperation(data as string);
    if (!op) throw new Error("rail operation missing after start");
    if (op.status !== "pending" || op.externalRef) return op; // a retry of a request already sent
    await recordPaymentMessage(op.transferId);
    return dispatch(op, () => rail.sendPayout(requestFor(op, args.note || "Transfert Bissobesse")));
}

export async function startRailCollection(args: {
    userId: string;
    accountId: string;
    provider: RailProvider;
    amountMinor: number;
    msisdn: string;
    note?: string;
    idempotencyKey: string;
}): Promise<RailOperation> {
    const rail = readyRail(args.provider, "collection");
    const { data, error } = await createAdminClient().rpc("start_rail_collection", {
        p_to_account: args.accountId,
        p_provider: args.provider,
        p_amount_minor: args.amountMinor,
        p_counterparty: args.msisdn,
        p_idempotency_key: args.idempotencyKey,
        p_created_by: args.userId,
        p_note: args.note ?? null,
    });
    if (error) throw new LedgerError(error.message);
    const op = await getRailOperation(data as string);
    if (!op) throw new Error("rail operation missing after start");
    if (op.status !== "pending" || op.externalRef) return op;
    const settled = await dispatch(op, () => rail.requestCollection(requestFor(op, args.note || "Recharge Bissobesse")));
    if (settled.status === "succeeded") await recordPaymentMessage(settled.transferId);
    return settled;
}

/** Asks the provider for the latest status of a pending operation and settles it. */
export async function refreshRailOperation(id: string): Promise<RailOperation | null> {
    const op = await getRailOperation(id);
    if (!op || op.status !== "pending") return op;
    const rail = getRail(op.provider);
    if (!rail) return op;
    const settled = await dispatch(op, () =>
        rail.getStatus({
            operationId: op.id,
            direction: op.direction,
            externalRef: op.externalRef,
            amount: minorToDecimalString(op.amountMinor, op.currency),
        }),
    );
    if (settled.direction === "collection" && settled.status === "succeeded") await recordPaymentMessage(settled.transferId);
    return settled;
}

// --- ISO 20022 ---------------------------------------------------------------

const PROVIDER_AGENT: Record<string, { name: string; memberId: string }> = {
    mtn_cm: { name: "MTN Mobile Money Cameroon", memberId: "MTNCM" },
    orange_cm: { name: "Orange Money Cameroun", memberId: "ORANGECM" },
    gimacpay: { name: "GIMAC", memberId: "GIMAC" },
    papss: { name: "PAPSS", memberId: "PAPSS" },
    sandbox: { name: "Sandbox wallet", memberId: "SANDBOX" },
    bank: { name: "Partner bank", memberId: "PARTNER" },
};

function ourAgent() {
    const bic = process.env.INSTITUTION_BIC?.trim();
    return bic ? { bic, name: "Bissobesse" } : { memberId: "BISSOBESSE", name: "Bissobesse" };
}

/**
 * Builds and stores the pacs.008 message for a transfer, once. Never throws:
 * a message failure must not undo a payment that already happened.
 */
export async function recordPaymentMessage(transferId: string): Promise<void> {
    try {
        const db = createAdminClient();
        const existing = await db.from("payment_messages").select("id").eq("transfer_id", transferId).limit(1);
        if (existing.data?.length) return;

        const { data: t, error } = await db
            .from("transfers")
            .select("id, from_account_id, to_account_id, amount_minor, currency, rail, note, idempotency_key, created_at")
            .eq("id", transferId)
            .maybeSingle();
        if (error || !t) throw new Error(error?.message ?? "transfer not found");

        const accountIds = [t.from_account_id, t.to_account_id].filter(Boolean) as string[];
        const [{ data: accounts }, { data: op }] = await Promise.all([
            db.from("financial_accounts").select("id, owner_id, share_id, display_name").in("id", accountIds),
            db.from("rail_operations").select("provider, counterparty").eq("transfer_id", transferId).maybeSingle(),
        ]);
        const ownerIds = (accounts ?? []).map((a) => a.owner_id);
        const { data: profiles } = ownerIds.length
            ? await db.from("profiles").select("id, first_name, last_name, country_code").in("id", ownerIds)
            : { data: [] as { id: string; first_name: string; last_name: string; country_code: string }[] };

        const side = (accountId: string | null) => {
            const a = (accounts ?? []).find((x) => x.id === accountId);
            if (!a) return null;
            const p = (profiles ?? []).find((x) => x.id === a.owner_id);
            const name = p ? `${p.first_name} ${p.last_name}`.trim() : a.display_name;
            return { name: name || a.display_name, account: a.share_id as string, country: p?.country_code ?? "CM" };
        };
        const wallet = op ? { name: op.counterparty, account: op.counterparty, country: "CM" } : null;
        const walletAgent = op ? PROVIDER_AGENT[op.provider] : PROVIDER_AGENT.bank;

        const debtor = side(t.from_account_id) ?? wallet;
        const creditor = side(t.to_account_id) ?? wallet;
        if (!debtor || !creditor) return;

        const now = new Date();
        const uetr = randomUUID();
        const messageId = newMessageId("BSB", now, randomUUID());
        const payload = buildPacs008({
            messageId,
            endToEndId: String(t.idempotency_key).replace(/[^A-Za-z0-9-]/g, "").slice(0, 35) || messageId,
            uetr,
            createdAt: now,
            settlementDate: new Date(t.created_at),
            currency: t.currency,
            amount: minorToDecimalString(Number(t.amount_minor), t.currency),
            debtor,
            creditor,
            debtorAgent: t.from_account_id ? ourAgent() : walletAgent,
            creditorAgent: t.to_account_id ? ourAgent() : walletAgent,
            remittanceInfo: t.note ?? undefined,
        });

        const { error: insertError } = await db.from("payment_messages").insert({
            transfer_id: transferId,
            message_type: PACS008_VERSION,
            direction: "outbound",
            message_id: messageId,
            end_to_end_id: payload.match(/<EndToEndId>([^<]*)<\/EndToEndId>/)?.[1] ?? messageId,
            uetr,
            payload,
        });
        if (insertError) throw new Error(insertError.message);
    } catch (e) {
        console.error("payment message not stored:", e);
    }
}
