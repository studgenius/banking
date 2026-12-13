-- Payment rails, currencies and ISO 20022 messages.
--
-- 1. A currencies table with the number of minor units for each currency, so
--    the ledger can hold more than XAF (PAPSS corridors, CAPSS later).
-- 2. rail_operations: every request sent to an outside rail (MTN MoMo, Orange
--    Money, GIMACPAY, PAPSS, or the sandbox rail). Money that leaves through a
--    rail first moves to an "in flight" account, then to the provider's float
--    when the provider confirms, or back to the customer if it fails.
-- 3. payment_messages: the ISO 20022 message (pacs.008) generated for each
--    transfer, kept for PAPSS and for audit.
--
-- Safe to run once after migrations 1 to 5.

-- ---------------------------------------------------------------------------
-- Currencies
-- ---------------------------------------------------------------------------
create table if not exists public.currencies (
  code char(3) primary key check (code ~ '^[A-Z]{3}$'),
  name text not null,
  minor_units smallint not null check (minor_units between 0 and 4),
  active boolean not null default true
);

insert into public.currencies (code, name, minor_units) values
  ('XAF', 'Franc CFA (CEMAC)', 0),
  ('XOF', 'Franc CFA (UEMOA)', 0),
  ('NGN', 'Nigerian naira', 2),
  ('GHS', 'Ghanaian cedi', 2),
  ('KES', 'Kenyan shilling', 2),
  ('ZAR', 'South African rand', 2),
  ('EUR', 'Euro', 2),
  ('USD', 'US dollar', 2),
  ('JMD', 'Jamaican dollar', 2),
  ('BBD', 'Barbados dollar', 2),
  ('TTD', 'Trinidad and Tobago dollar', 2)
on conflict (code) do nothing;

alter table public.financial_accounts
  add constraint financial_accounts_currency_fk foreign key (currency) references public.currencies (code);
alter table public.ledger_accounts
  add constraint ledger_accounts_currency_fk foreign key (currency) references public.currencies (code);
alter table public.postings
  add constraint postings_currency_fk foreign key (currency) references public.currencies (code);
alter table public.transfers
  add constraint transfers_currency_fk foreign key (currency) references public.currencies (code);

alter table public.currencies enable row level security;
create policy "currencies are public" on public.currencies for select to anon, authenticated using (true);
grant select on public.currencies to anon, authenticated;
grant select, insert, update on public.currencies to service_role;

-- ---------------------------------------------------------------------------
-- Rails
-- ---------------------------------------------------------------------------
alter type public.rail add value if not exists 'papss';
alter type public.rail add value if not exists 'sandbox';

-- Float accounts mirror what each provider holds for us; in-flight accounts
-- hold money sent to a provider that has not confirmed yet.
insert into public.ledger_accounts (system_code, currency, allow_negative) values
  ('float:papss', 'XAF', true),
  ('float:sandbox', 'XAF', true),
  ('inflight:mtn_cm', 'XAF', true),
  ('inflight:orange_cm', 'XAF', true),
  ('inflight:gimacpay', 'XAF', true),
  ('inflight:papss', 'XAF', true),
  ('inflight:sandbox', 'XAF', true)
on conflict (system_code) do nothing;

create table if not exists public.rail_operations (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('collection', 'payout')),
  provider text not null check (provider in ('mtn_cm', 'orange_cm', 'gimacpay', 'papss', 'sandbox')),
  account_id uuid not null references public.financial_accounts (id),
  user_id uuid not null references auth.users (id),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null references public.currencies (code),
  counterparty text not null,             -- phone number (E.164) or account ID at the provider
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  external_ref text,                      -- the provider's reference for this request
  provider_status text,
  failure_reason text,
  redirect_url text,                      -- set when the payer must approve on the provider's page
  transfer_id uuid not null references public.transfers (id),
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists rail_operations_user_idx on public.rail_operations (user_id, created_at desc);
create index if not exists rail_operations_pending_idx on public.rail_operations (provider, status) where status = 'pending';
create unique index if not exists rail_operations_external_ref_idx on public.rail_operations (provider, external_ref)
  where external_ref is not null;
create trigger rail_operations_updated_at before update on public.rail_operations
  for each row execute function public.set_updated_at();

alter table public.rail_operations enable row level security;
create policy "own rail operations" on public.rail_operations
  for select to authenticated using (user_id = auth.uid());
grant select on public.rail_operations to authenticated;
grant select, insert, update on public.rail_operations to service_role;

create or replace function public.rail_for_provider(p_provider text)
returns public.rail language plpgsql immutable as $$
begin
  -- plpgsql so the new enum values are only read when the function runs.
  return (case p_provider
    when 'mtn_cm' then 'mtn_momo'
    when 'orange_cm' then 'orange_money'
    else p_provider
  end)::public.rail;
end $$;

-- Starts a payout: moves the money from the customer to the provider's
-- in-flight account and records a pending operation. Server only.
create or replace function public.start_rail_payout(
  p_from_account uuid,
  p_provider text,
  p_amount_minor bigint,
  p_counterparty text,
  p_idempotency_key text,
  p_created_by uuid,
  p_note text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_existing uuid;
  v_from public.ledger_accounts;
  v_inflight public.ledger_accounts;
  v_balance bigint;
  v_entry uuid;
  v_transfer uuid;
  v_op uuid;
begin
  if p_amount_minor <= 0 then
    raise exception 'amount must be positive';
  end if;

  select id into v_existing from public.rail_operations where idempotency_key = p_idempotency_key;
  if found then
    return v_existing;
  end if;

  if not exists (select 1 from public.financial_accounts
                 where id = p_from_account and owner_id = p_created_by and status = 'active') then
    raise exception 'source account is not an active account of this user';
  end if;

  select * into v_from from public.ledger_accounts where financial_account_id = p_from_account for update;
  select * into v_inflight from public.ledger_accounts where system_code = 'inflight:' || p_provider;
  if v_from.id is null or v_inflight.id is null then
    raise exception 'ledger account missing';
  end if;
  if v_from.currency <> v_inflight.currency then
    raise exception 'currency mismatch';
  end if;

  select coalesce(sum(amount_minor), 0) into v_balance from public.postings where ledger_account_id = v_from.id;
  if not v_from.allow_negative and v_balance < p_amount_minor then
    raise exception 'insufficient funds';
  end if;

  insert into public.journal_entries (kind, description, idempotency_key, created_by)
  values ('withdrawal', p_note, p_idempotency_key, p_created_by)
  returning id into v_entry;

  insert into public.postings (entry_id, ledger_account_id, amount_minor, currency) values
    (v_entry, v_from.id, -p_amount_minor, v_from.currency),
    (v_entry, v_inflight.id, p_amount_minor, v_from.currency);

  insert into public.transfers (from_account_id, to_account_id, amount_minor, currency, status, rail,
                                note, journal_entry_id, idempotency_key, created_by)
  values (p_from_account, null, p_amount_minor, v_from.currency, 'pending', public.rail_for_provider(p_provider),
          p_note, v_entry, p_idempotency_key, p_created_by)
  returning id into v_transfer;

  insert into public.rail_operations (direction, provider, account_id, user_id, amount_minor, currency,
                                      counterparty, transfer_id, idempotency_key)
  values ('payout', p_provider, p_from_account, p_created_by, p_amount_minor, v_from.currency,
          p_counterparty, v_transfer, p_idempotency_key)
  returning id into v_op;

  return v_op;
end $$;

-- Starts a collection (the customer pays in from their wallet). No money
-- moves until the provider confirms. Server only.
create or replace function public.start_rail_collection(
  p_to_account uuid,
  p_provider text,
  p_amount_minor bigint,
  p_counterparty text,
  p_idempotency_key text,
  p_created_by uuid,
  p_note text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_existing uuid;
  v_currency char(3);
  v_transfer uuid;
  v_op uuid;
begin
  if p_amount_minor <= 0 then
    raise exception 'amount must be positive';
  end if;

  select id into v_existing from public.rail_operations where idempotency_key = p_idempotency_key;
  if found then
    return v_existing;
  end if;

  select currency into v_currency from public.financial_accounts
  where id = p_to_account and owner_id = p_created_by and status = 'active';
  if not found then
    raise exception 'destination account is not active';
  end if;

  insert into public.transfers (from_account_id, to_account_id, amount_minor, currency, status, rail,
                                note, idempotency_key, created_by)
  values (null, p_to_account, p_amount_minor, v_currency, 'pending', public.rail_for_provider(p_provider),
          p_note, p_idempotency_key, p_created_by)
  returning id into v_transfer;

  insert into public.rail_operations (direction, provider, account_id, user_id, amount_minor, currency,
                                      counterparty, transfer_id, idempotency_key)
  values ('collection', p_provider, p_to_account, p_created_by, p_amount_minor, v_currency,
          p_counterparty, v_transfer, p_idempotency_key)
  returning id into v_op;

  return v_op;
end $$;

-- Records the provider's final answer and posts the matching ledger entry.
-- Calling it again for an operation that is already final changes nothing.
-- Server only.
create or replace function public.complete_rail_operation(
  p_operation uuid,
  p_succeeded boolean,
  p_external_ref text default null,
  p_provider_status text default null,
  p_failure_reason text default null
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_op public.rail_operations;
  v_customer public.ledger_accounts;
  v_float public.ledger_accounts;
  v_inflight public.ledger_accounts;
  v_entry uuid;
begin
  select * into v_op from public.rail_operations where id = p_operation for update;
  if not found then
    raise exception 'rail operation not found';
  end if;
  if v_op.status <> 'pending' then
    return v_op.status;
  end if;

  select * into v_customer from public.ledger_accounts where financial_account_id = v_op.account_id;
  select * into v_float from public.ledger_accounts where system_code = 'float:' || v_op.provider;
  select * into v_inflight from public.ledger_accounts where system_code = 'inflight:' || v_op.provider;
  if v_customer.id is null or v_float.id is null or v_inflight.id is null then
    raise exception 'ledger account missing';
  end if;

  if v_op.direction = 'payout' then
    insert into public.journal_entries (kind, description, idempotency_key)
    values (case when p_succeeded then 'payout_settled' else 'reversal' end,
            coalesce(p_failure_reason, p_provider_status),
            v_op.idempotency_key || ':complete')
    returning id into v_entry;
    if p_succeeded then
      -- The provider paid the recipient from our float.
      insert into public.postings (entry_id, ledger_account_id, amount_minor, currency) values
        (v_entry, v_inflight.id, -v_op.amount_minor, v_op.currency),
        (v_entry, v_float.id, v_op.amount_minor, v_op.currency);
    else
      -- The payout failed: give the money back to the customer.
      insert into public.postings (entry_id, ledger_account_id, amount_minor, currency) values
        (v_entry, v_inflight.id, -v_op.amount_minor, v_op.currency),
        (v_entry, v_customer.id, v_op.amount_minor, v_op.currency);
    end if;
  elsif p_succeeded then
    insert into public.journal_entries (kind, description, idempotency_key)
    values ('deposit', p_provider_status, v_op.idempotency_key || ':complete')
    returning id into v_entry;
    insert into public.postings (entry_id, ledger_account_id, amount_minor, currency) values
      (v_entry, v_float.id, -v_op.amount_minor, v_op.currency),
      (v_entry, v_customer.id, v_op.amount_minor, v_op.currency);
    update public.transfers set journal_entry_id = v_entry where id = v_op.transfer_id;
  end if;

  update public.rail_operations
     set status = case when p_succeeded then 'succeeded' else 'failed' end,
         external_ref = coalesce(p_external_ref, external_ref),
         provider_status = p_provider_status,
         failure_reason = p_failure_reason,
         completed_at = now()
   where id = p_operation;

  update public.transfers
     set status = case when p_succeeded then 'completed'::public.transfer_status
                       when v_op.direction = 'payout' then 'reversed'::public.transfer_status
                       else 'failed'::public.transfer_status end,
         external_ref = coalesce(p_external_ref, external_ref),
         resolved_at = now()
   where id = v_op.transfer_id;

  return case when p_succeeded then 'succeeded' else 'failed' end;
end $$;

revoke all on function public.start_rail_payout(uuid, text, bigint, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.start_rail_collection(uuid, text, bigint, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.complete_rail_operation(uuid, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.start_rail_payout(uuid, text, bigint, text, text, uuid, text) to service_role;
grant execute on function public.start_rail_collection(uuid, text, bigint, text, text, uuid, text) to service_role;
grant execute on function public.complete_rail_operation(uuid, boolean, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- ISO 20022 messages
-- ---------------------------------------------------------------------------
create table if not exists public.payment_messages (
  id uuid primary key default gen_random_uuid(),
  transfer_id uuid not null references public.transfers (id),
  message_type text not null,             -- e.g. 'pacs.008.001.08'
  direction text not null default 'outbound' check (direction in ('outbound', 'inbound')),
  message_id text not null unique,        -- GrpHdr/MsgId
  end_to_end_id text not null,
  uetr uuid not null,
  payload text not null,
  created_at timestamptz not null default now()
);
create index if not exists payment_messages_transfer_idx on public.payment_messages (transfer_id);
create trigger payment_messages_append_only before update or delete on public.payment_messages
  for each row execute function public.forbid_change();

-- Server only: no browser access.
alter table public.payment_messages enable row level security;
grant select, insert on public.payment_messages to service_role;
