-- Fraud rules v1: transfers the risk engine holds are stored with status
-- 'held' and no ledger entry. The user confirms (with a fresh two-step code)
-- or cancels them. Confirming posts the money atomically, with the same checks
-- as post_internal_transfer.

alter table public.transfers add column if not exists hold_reason text;
alter table public.transfers add column if not exists resolved_at timestamptz;

create index if not exists transfers_status_idx on public.transfers (status) where status = 'held';

-- Records a held transfer (no money moves). Server only.
create or replace function public.create_held_transfer(
  p_from_account uuid,
  p_to_account uuid,
  p_amount_minor bigint,
  p_idempotency_key text,
  p_created_by uuid,
  p_hold_reason text,
  p_risk_score numeric,
  p_note text default null,
  p_recipient_email text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_existing uuid;
  v_currency char(3);
  v_transfer uuid;
begin
  if p_amount_minor <= 0 then
    raise exception 'amount must be positive';
  end if;

  select id into v_existing from public.transfers where idempotency_key = p_idempotency_key;
  if found then
    return v_existing;
  end if;

  select currency into v_currency from public.financial_accounts
  where id = p_from_account and owner_id = p_created_by and status = 'active';
  if not found then
    raise exception 'source account is not an active account of this user';
  end if;

  insert into public.transfers (from_account_id, to_account_id, amount_minor, currency, status, rail,
                                note, recipient_email, risk_score, hold_reason, idempotency_key, created_by)
  values (p_from_account, p_to_account, p_amount_minor, v_currency, 'held', 'internal',
          p_note, p_recipient_email, p_risk_score, p_hold_reason, p_idempotency_key, p_created_by)
  returning id into v_transfer;

  return v_transfer;
end $$;

-- Confirms a held transfer and moves the money. Server only.
create or replace function public.release_held_transfer(p_transfer uuid, p_user uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_t public.transfers;
  v_from_ledger public.ledger_accounts;
  v_to_ledger public.ledger_accounts;
  v_balance bigint;
  v_entry uuid;
begin
  select * into v_t from public.transfers where id = p_transfer for update;
  if not found or v_t.created_by <> p_user then
    raise exception 'transfer not found';
  end if;
  if v_t.status <> 'held' then
    raise exception 'transfer is not on hold';
  end if;

  if not exists (select 1 from public.financial_accounts
                 where id = v_t.from_account_id and owner_id = p_user and status = 'active') then
    raise exception 'source account is not an active account of this user';
  end if;
  if not exists (select 1 from public.financial_accounts where id = v_t.to_account_id and status = 'active') then
    raise exception 'destination account is not active';
  end if;

  perform 1 from public.ledger_accounts
  where financial_account_id in (v_t.from_account_id, v_t.to_account_id)
  order by id for update;

  select * into v_from_ledger from public.ledger_accounts where financial_account_id = v_t.from_account_id;
  select * into v_to_ledger from public.ledger_accounts where financial_account_id = v_t.to_account_id;

  select coalesce(sum(amount_minor), 0) into v_balance
  from public.postings where ledger_account_id = v_from_ledger.id;
  if not v_from_ledger.allow_negative and v_balance < v_t.amount_minor then
    raise exception 'insufficient funds';
  end if;

  insert into public.journal_entries (kind, description, idempotency_key, created_by)
  values ('transfer', v_t.note, v_t.idempotency_key, p_user)
  returning id into v_entry;

  insert into public.postings (entry_id, ledger_account_id, amount_minor, currency) values
    (v_entry, v_from_ledger.id, -v_t.amount_minor, v_t.currency),
    (v_entry, v_to_ledger.id, v_t.amount_minor, v_t.currency);

  update public.transfers
  set status = 'completed', journal_entry_id = v_entry, resolved_at = now()
  where id = p_transfer;

  return p_transfer;
end $$;

-- Cancels a held transfer. No money had moved. Server only.
create or replace function public.cancel_held_transfer(p_transfer uuid, p_user uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
begin
  update public.transfers
  set status = 'failed', resolved_at = now()
  where id = p_transfer and created_by = p_user and status = 'held';
  if not found then
    raise exception 'transfer is not on hold';
  end if;
  return p_transfer;
end $$;

revoke all on function public.create_held_transfer(uuid, uuid, bigint, text, uuid, text, numeric, text, text) from public, anon, authenticated;
revoke all on function public.release_held_transfer(uuid, uuid) from public, anon, authenticated;
revoke all on function public.cancel_held_transfer(uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_held_transfer(uuid, uuid, bigint, text, uuid, text, numeric, text, text) to service_role;
grant execute on function public.release_held_transfer(uuid, uuid) to service_role;
grant execute on function public.cancel_held_transfer(uuid, uuid) to service_role;

-- Browsers keep read access to their own transfers, including the new columns.
grant select on public.transfers to authenticated;
