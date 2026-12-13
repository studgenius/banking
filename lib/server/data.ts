// Server-only data access on Supabase, using the secret key (bypasses
// row-level security). These functions do NOT check who is calling, so they
// must never be exported from a "use server" file. Server actions and route
// handlers call them only after checking the signed-in user.
import { randomUUID } from "node:crypto";
import { createAdminClient } from "../supabase/server";
import { decryptSecret, encryptSecret } from "./crypto";

type AccountRow = {
    id: string;
    owner_id: string;
    kind: string;
    provider: string;
    display_name: string;
    currency: string;
    status: string;
    masked_number: string | null;
    external_ref: string | null;
    provider_token_encrypted: string | null;
    share_id: string;
    frozen_reason?: string | null;
};

function toBank(row: AccountRow): Bank {
    return {
        $id: row.id,
        userId: row.owner_id,
        accountId: row.external_ref ?? "",
        accessToken: decryptSecret(row.provider_token_encrypted),
        sharableId: row.share_id,
        kind: row.kind,
        provider: row.provider,
        displayName: row.display_name,
        maskedNumber: row.masked_number ?? "",
        currency: row.currency,
        status: row.status,
        frozenReason: row.frozen_reason ?? null,
    };
}

function fail(context: string, error: { message: string } | null): never {
    throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

export async function getUserInfo({ userId }: getUserInfoProps): Promise<User | null> {
    const db = createAdminClient();
    const [{ data: initialProfile, error }, { data: authUser }] = await Promise.all([
        db.from("profiles").select("*").eq("id", userId).maybeSingle(),
        db.auth.admin.getUserById(userId),
    ]);
    if (error) fail("getUserInfo", error);
    let profile = initialProfile;
    if (!profile) {
        // Accounts created before the schema existed have no profile row.
        // Create it from the sign-up details so they can still sign in.
        const user = authUser?.user;
        if (!user) return null;
        const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
        const { data: created, error: insertError } = await db
            .from("profiles")
            .upsert(
                {
                    id: user.id,
                    first_name: typeof meta.first_name === "string" ? meta.first_name : "",
                    last_name: typeof meta.last_name === "string" ? meta.last_name : "",
                    preferred_language: meta.preferred_language === "en" ? "en" : "fr",
                },
                { onConflict: "id" },
            )
            .select("*")
            .single();
        if (insertError) fail("getUserInfo (create profile)", insertError);
        profile = created;
    }
    return {
        $id: profile.id,
        userId: profile.id,
        email: authUser?.user?.email ?? "",
        firstName: profile.first_name,
        lastName: profile.last_name,
        name: `${profile.first_name} ${profile.last_name}`.trim(),
        address1: profile.address_line ?? "",
        city: profile.city ?? "",
        dateOfBirth: profile.date_of_birth ?? "",
        phone: profile.phone_e164 ?? "",
        preferredLanguage: profile.preferred_language,
        kycTier: profile.kyc_tier,
    };
}

export async function updateProfile(userId: string, fields: Record<string, unknown>) {
    const { error } = await createAdminClient().from("profiles").update(fields).eq("id", userId);
    if (error) fail("updateProfile", error);
}

export async function createBankAccount(props: {
    userId: string;
    kind: string;
    provider: string;
    displayName: string;
    maskedNumber?: string | null;
    externalRef: string;
    accessToken?: string;
}): Promise<Bank> {
    const { data, error } = await createAdminClient()
        .from("financial_accounts")
        .insert({
            owner_id: props.userId,
            kind: props.kind,
            provider: props.provider,
            display_name: props.displayName,
            masked_number: props.maskedNumber ?? null,
            external_ref: props.externalRef,
            provider_token_encrypted: props.accessToken ? encryptSecret(props.accessToken) : null,
        })
        .select("*")
        .single();
    if (error) fail("createBankAccount", error);
    return toBank(data as AccountRow);
}

export async function getBanks({ userId }: getBanksProps): Promise<Bank[]> {
    const { data, error } = await createAdminClient()
        .from("financial_accounts")
        .select("*")
        .eq("owner_id", userId)
        .neq("status", "closed")
        .order("created_at");
    if (error) fail("getBanks", error);
    return (data as AccountRow[]).map(toBank);
}

export async function getBank({ documentId }: getBankProps): Promise<Bank | null> {
    const { data, error } = await createAdminClient()
        .from("financial_accounts")
        .select("*")
        .eq("id", documentId)
        .maybeSingle();
    if (error) fail("getBank", error);
    return data ? toBank(data as AccountRow) : null;
}

export async function getBankBySharableId(sharableId: string): Promise<Bank | null> {
    const { data, error } = await createAdminClient()
        .from("financial_accounts")
        .select("*")
        .eq("share_id", sharableId)
        .maybeSingle();
    if (error) fail("getBankBySharableId", error);
    return data ? toBank(data as AccountRow) : null;
}

/** Ledger balances (minor units) for the given accounts. */
export async function getBalances(accountIds: string[]): Promise<Record<string, number>> {
    if (accountIds.length === 0) return {};
    const { data, error } = await createAdminClient()
        .from("ledger_balances")
        .select("financial_account_id, balance_minor")
        .in("financial_account_id", accountIds);
    if (error) fail("getBalances", error);
    const balances: Record<string, number> = {};
    for (const id of accountIds) balances[id] = 0;
    for (const row of data ?? []) balances[row.financial_account_id] = Number(row.balance_minor);
    return balances;
}

/** Ledger transfers into or out of an account, newest first, in the shape the UI uses. */
export async function getTransactionsByBankId({ bankId }: getTransactionsByBankIdProps) {
    const { data, error } = await createAdminClient()
        .from("transfers")
        .select("id, from_account_id, to_account_id, amount_minor, status, rail, note, created_at")
        .or(`from_account_id.eq.${bankId},to_account_id.eq.${bankId}`)
        .order("created_at", { ascending: false })
        .limit(200);
    if (error) fail("getTransactionsByBankId", error);
    return (data ?? []).map((t) => ({
        $id: t.id,
        name: t.note || (t.from_account_id ? "Transfer" : "Deposit"),
        amount: Number(t.amount_minor),
        $createdAt: t.created_at,
        channel: t.rail,
        category: t.from_account_id ? "Transfer" : "Deposit",
        senderBankId: t.from_account_id,
        receiverBankId: t.to_account_id,
        status: t.status,
    }));
}

export async function postInternalTransfer(args: {
    fromAccountId: string;
    toAccountId: string;
    amountMinor: number;
    idempotencyKey: string;
    userId: string;
    note?: string;
    recipientEmail?: string;
}): Promise<string> {
    const { data, error } = await createAdminClient().rpc("post_internal_transfer", {
        p_from_account: args.fromAccountId,
        p_to_account: args.toAccountId,
        p_amount_minor: args.amountMinor,
        p_idempotency_key: args.idempotencyKey,
        p_created_by: args.userId,
        p_note: args.note ?? null,
        p_recipient_email: args.recipientEmail ?? null,
    });
    if (error) throw new LedgerError(error.message);
    return data as string;
}

export async function postDeposit(args: {
    toAccountId: string;
    amountMinor: number;
    userId: string;
    note?: string;
    idempotencyKey?: string;
}): Promise<string> {
    const { data, error } = await createAdminClient().rpc("post_deposit", {
        p_to_account: args.toAccountId,
        p_amount_minor: args.amountMinor,
        p_idempotency_key: args.idempotencyKey ?? randomUUID(),
        p_created_by: args.userId,
        p_note: args.note ?? null,
    });
    if (error) throw new LedgerError(error.message);
    return data as string;
}

/** An error raised by the ledger functions, such as "insufficient funds". */
export class LedgerError extends Error {}

/** Append-only audit trail. Never throws: auditing must not break the action. */
export async function writeAudit(entry: {
    actorId?: string | null;
    action: string;
    targetType?: string;
    targetId?: string;
    ip?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
}) {
    try {
        const { error } = await createAdminClient().from("audit_log").insert({
            actor_id: entry.actorId ?? null,
            action: entry.action,
            target_type: entry.targetType ?? null,
            target_id: entry.targetId ?? null,
            ip: entry.ip ?? null,
            user_agent: entry.userAgent ?? null,
            metadata: entry.metadata ?? {},
        });
        if (error) console.error("audit_log insert failed:", error.message);
    } catch (e) {
        console.error("audit_log insert failed:", e);
    }
}

// --- Fraud rules v1: holds, freezes, alerts and compliance cases ----------

export async function createHeldTransfer(args: {
    fromAccountId: string;
    toAccountId: string;
    amountMinor: number;
    idempotencyKey: string;
    userId: string;
    holdReason: string;
    riskScore: number;
    note?: string;
    recipientEmail?: string;
}): Promise<string> {
    const { data, error } = await createAdminClient().rpc("create_held_transfer", {
        p_from_account: args.fromAccountId,
        p_to_account: args.toAccountId,
        p_amount_minor: args.amountMinor,
        p_idempotency_key: args.idempotencyKey,
        p_created_by: args.userId,
        p_hold_reason: args.holdReason,
        p_risk_score: args.riskScore,
        p_note: args.note ?? null,
        p_recipient_email: args.recipientEmail ?? null,
    });
    if (error) throw new LedgerError(error.message);
    return data as string;
}

export async function releaseHeldTransfer(transferId: string, userId: string): Promise<void> {
    const { error } = await createAdminClient().rpc("release_held_transfer", { p_transfer: transferId, p_user: userId });
    if (error) throw new LedgerError(error.message);
}

export async function cancelHeldTransfer(transferId: string, userId: string): Promise<void> {
    const { error } = await createAdminClient().rpc("cancel_held_transfer", { p_transfer: transferId, p_user: userId });
    if (error) throw new LedgerError(error.message);
}

export async function getHeldTransfers(userId: string) {
    const { data, error } = await createAdminClient()
        .from("transfers")
        .select("id, amount_minor, currency, note, hold_reason, created_at, to_account_id")
        .eq("created_by", userId)
        .eq("status", "held")
        .order("created_at", { ascending: false });
    if (error) fail("getHeldTransfers", error);
    return data ?? [];
}

export async function setAccountFrozen(accountId: string, frozen: boolean, reason?: string) {
    const { error } = await createAdminClient()
        .from("financial_accounts")
        .update(frozen
            ? { status: "frozen", frozen_reason: reason ?? null, frozen_at: new Date().toISOString() }
            : { status: "active", frozen_reason: null, frozen_at: null })
        .eq("id", accountId)
        .neq("status", "closed");
    if (error) fail("setAccountFrozen", error);
}

export async function createAlert(args: { userId: string; kind: string; title: string; body: string; riskEventId?: string | null }) {
    const { error } = await createAdminClient().from("alerts").insert({
        user_id: args.userId,
        kind: args.kind,
        title: args.title,
        body: args.body,
        risk_event_id: args.riskEventId ?? null,
    });
    if (error) console.error("alert insert failed:", error.message);
}

export async function openComplianceCase(args: { userId: string; reason: string; riskEventIds: string[] }) {
    const { error } = await createAdminClient().from("compliance_cases").insert({
        user_id: args.userId,
        reason: args.reason,
        risk_event_ids: args.riskEventIds,
    });
    if (error) console.error("compliance case insert failed:", error.message);
}
