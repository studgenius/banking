-- Core schema: customers, accounts (bank, card, mobile money), double-entry
-- ledger, transfers, devices, risk events, compliance cases and audit log.
--
-- Money is stored as bigint minor units (XAF has no minor unit, so 1 = 1 FCFA).
-- The browser only ever READS its own rows (row-level security). Every write
-- goes through the server with the service role, so the app can run risk
-- checks and write the audit log first.

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.account_kind as enum (
  'bank', 'card', 'mtn_momo', 'orange_money', 'savings', 'partner_wallet'
);
create type public.account_status as enum ('active', 'frozen', 'closed');
create type public.card_status as enum ('active', 'frozen', 'blocked', 'expired');
create type public.card_network as enum ('gimac', 'visa', 'mastercard');
create type public.transfer_status as enum ('pending', 'held', 'completed', 'failed', 'reversed');
create type public.rail as enum ('internal', 'mtn_momo', 'orange_money', 'gimacpay', 'card', 'bank');
create type public.risk_decision as enum ('allow', 'step_up', 'hold', 'freeze', 'block');
create type public.case_status as enum ('open', 'investigating', 'closed_no_action', 'reported');

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function public.forbid_change()
returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name;
end $$;

-- ---------------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text not null,
  last_name text not null,
  phone_e164 text unique check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  date_of_birth date,
  country_code char(2) not null default 'CM',
  city text,
  address_line text,
  preferred_language text not null default 'fr' check (preferred_language in ('fr', 'en')),
  -- 0 = phone only, 1 = ID checked, 2 = ID + selfie, 3 = full (address, income source)
  kyc_tier smallint not null default 0 check (kyc_tier between 0 and 3),
  kyc_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Accounts: every bank account, card account and wallet a customer holds
-- ---------------------------------------------------------------------------
create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete restrict,
  kind public.account_kind not null,
  provider text not null,                 -- e.g. 'partner_bank', 'mtn_cm', 'orange_cm'
  display_name text not null,
  currency char(3) not null default 'XAF',
  status public.account_status not null default 'active',
  masked_number text,                     -- last digits only, never a full number
  external_ref text,                      -- the provider's ID for this account
  provider_token_encrypted text,          -- encrypted by the app (AES-256-GCM), never plain
  share_id text not null unique default replace(gen_random_uuid()::text, '-', ''),
  frozen_reason text,
  frozen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, external_ref)
);
create index financial_accounts_owner_idx on public.financial_accounts (owner_id);
create trigger financial_accounts_updated_at before update on public.financial_accounts
  for each row execute function public.set_updated_at();

create table public.cards (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.financial_accounts (id) on delete restrict,
  network public.card_network not null,
  last4 char(4) not null check (last4 ~ '^[0-9]{4}$'),
  expiry_month smallint not null check (expiry_month between 1 and 12),
  expiry_year smallint not null check (expiry_year between 2024 and 2100),
  status public.card_status not null default 'active',
  issuer_token text not null,             -- the issuer's token; the full card number is never stored
  is_virtual boolean not null default true,
  daily_limit_minor bigint check (daily_limit_minor > 0),
  frozen_reason text,
  frozen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index cards_account_idx on public.cards (account_id);
create trigger cards_updated_at before update on public.cards
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Double-entry ledger
-- ---------------------------------------------------------------------------
-- One ledger account per customer account, plus system accounts (for example
-- money held at a mobile money provider, fees, suspense).
create table public.ledger_accounts (
  id uuid primary key default gen_random_uuid(),
  financial_account_id uuid unique references public.financial_accounts (id) on delete restrict,
  system_code text unique,
  currency char(3) not null default 'XAF',
  allow_negative boolean not null default false,
  created_at timestamptz not null default now(),
  check ((financial_account_id is null) <> (system_code is null))
);

create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  kind text not null,                     -- 'transfer', 'deposit', 'withdrawal', 'fee', 'reversal'
  description text,
  idempotency_key text not null unique,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now()
);

create table public.postings (
  id bigint generated always as identity primary key,
  entry_id uuid not null references public.journal_entries (id) on delete restrict,
  ledger_account_id uuid not null references public.ledger_accounts (id) on delete restrict,
  amount_minor bigint not null check (amount_minor <> 0),   -- positive = credit, negative = debit
  currency char(3) not null,
  created_at timestamptz not null default now()
);
create index postings_ledger_account_idx on public.postings (ledger_account_id);
create index postings_entry_idx on public.postings (entry_id);

create trigger journal_entries_append_only before update or delete on public.journal_entries
  for each row execute function public.forbid_change();
create trigger postings_append_only before update or delete on public.postings
  for each row execute function public.forbid_change();

-- Every journal entry must balance to zero per currency, checked at commit.
create or replace function public.check_entry_balanced()
returns trigger language plpgsql as $$
declare
  unbalanced record;
begin
  select currency, sum(amount_minor) as total into unbalanced
  from public.postings
  where entry_id = new.entry_id
  group by currency
  having sum(amount_minor) <> 0
  limit 1;
  if found then
    raise exception 'journal entry % does not balance in % (off by %)', new.entry_id, unbalanced.currency, unbalanced.total;
  end if;
  return null;
end $$;
create constraint trigger postings_balanced after insert on public.postings
  deferrable initially deferred
  for each row execute function public.check_entry_balanced();

create view public.ledger_balances with (security_invoker = true) as
select la.id as ledger_account_id,
       la.financial_account_id,
       la.system_code,
       la.currency,
       coalesce(sum(p.amount_minor), 0)::bigint as balance_minor
from public.ledger_accounts la
left join public.postings p on p.ledger_account_id = la.id
group by la.id;

-- ---------------------------------------------------------------------------
-- Transfers
-- ---------------------------------------------------------------------------
create table public.transfers (
  id uuid primary key default gen_random_uuid(),
  from_account_id uuid references public.financial_accounts (id),
  to_account_id uuid references public.financial_accounts (id),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null default 'XAF',
  status public.transfer_status not null default 'pending',
  rail public.rail not null default 'internal',
  external_ref text,
  note text,
  recipient_email text,
  risk_score numeric(5, 2),
  journal_entry_id uuid references public.journal_entries (id),
  idempotency_key text not null unique,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_account_id is not null or to_account_id is not null),
  check (from_account_id is distinct from to_account_id)
);
create index transfers_from_idx on public.transfers (from_account_id, created_at desc);
create index transfers_to_idx on public.transfers (to_account_id, created_at desc);
create trigger transfers_updated_at before update on public.transfers
  for each row execute function public.set_updated_at();

-- Moves money between two customer accounts in one atomic step. Server only.
create or replace function public.post_internal_transfer(
  p_from_account uuid,
  p_to_account uuid,
  p_amount_minor bigint,
  p_idempotency_key text,
  p_created_by uuid,
  p_note text default null,
  p_recipient_email text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_existing uuid;
  v_from_ledger public.ledger_accounts;
  v_to_ledger public.ledger_accounts;
  v_balance bigint;
  v_entry uuid;
  v_transfer uuid;
begin
  if p_amount_minor <= 0 then
    raise exception 'amount must be positive';
  end if;

  select id into v_existing from public.transfers where idempotency_key = p_idempotency_key;
  if found then
    return v_existing;  -- the same request was already processed
  end if;

  if not exists (
    select 1 from public.financial_accounts
    where id = p_from_account and owner_id = p_created_by and status = 'active'
  ) then
    raise exception 'source account is not an active account of this user';
  end if;
  if not exists (select 1 from public.financial_accounts where id = p_to_account and status = 'active') then
    raise exception 'destination account is not active';
  end if;

  -- Lock both ledger accounts in a fixed order to avoid deadlocks.
  perform 1 from public.ledger_accounts
  where financial_account_id in (p_from_account, p_to_account)
  order by id for update;

  select * into v_from_ledger from public.ledger_accounts where financial_account_id = p_from_account;
  select * into v_to_ledger from public.ledger_accounts where financial_account_id = p_to_account;
  if v_from_ledger.id is null or v_to_ledger.id is null then
    raise exception 'ledger account missing';
  end if;
  if v_from_ledger.currency <> v_to_ledger.currency then
    raise exception 'currency mismatch';
  end if;

  select coalesce(sum(amount_minor), 0) into v_balance
  from public.postings where ledger_account_id = v_from_ledger.id;
  if not v_from_ledger.allow_negative and v_balance < p_amount_minor then
    raise exception 'insufficient funds';
  end if;

  insert into public.journal_entries (kind, description, idempotency_key, created_by)
  values ('transfer', p_note, p_idempotency_key, p_created_by)
  returning id into v_entry;

  insert into public.postings (entry_id, ledger_account_id, amount_minor, currency) values
    (v_entry, v_from_ledger.id, -p_amount_minor, v_from_ledger.currency),
    (v_entry, v_to_ledger.id, p_amount_minor, v_to_ledger.currency);

  insert into public.transfers (from_account_id, to_account_id, amount_minor, currency, status, rail,
                                note, recipient_email, journal_entry_id, idempotency_key, created_by)
  values (p_from_account, p_to_account, p_amount_minor, v_from_ledger.currency, 'completed', 'internal',
          p_note, p_recipient_email, v_entry, p_idempotency_key, p_created_by)
  returning id into v_transfer;

  return v_transfer;
end $$;

-- Create a ledger account automatically for every new customer account.
create or replace function public.create_ledger_account()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.ledger_accounts (financial_account_id, currency) values (new.id, new.currency);
  return new;
end $$;
create trigger financial_accounts_ledger after insert on public.financial_accounts
  for each row execute function public.create_ledger_account();

-- ---------------------------------------------------------------------------
-- Security: devices, risk events, alerts
-- ---------------------------------------------------------------------------
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  label text,
  platform text,
  fingerprint_hash text not null,
  trusted boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (user_id, fingerprint_hash)
);

create table public.risk_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id),
  account_id uuid references public.financial_accounts (id),
  card_id uuid references public.cards (id),
  transfer_id uuid references public.transfers (id),
  device_id uuid references public.devices (id),
  event_type text not null,               -- 'login', 'device_change', 'transfer', 'card_auth', ...
  score numeric(5, 2) not null,
  decision public.risk_decision not null,
  reasons jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create index risk_events_user_idx on public.risk_events (user_id, created_at desc);
create trigger risk_events_append_only before update or delete on public.risk_events
  for each row execute function public.forbid_change();

create table public.alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,                     -- 'card_frozen', 'transfer_held', 'new_device', ...
  title text not null,
  body text not null,
  risk_event_id uuid references public.risk_events (id),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index alerts_user_idx on public.alerts (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Compliance and audit (no browser access at all)
-- ---------------------------------------------------------------------------
create table public.compliance_cases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id),
  status public.case_status not null default 'open',
  reason text not null,
  risk_event_ids uuid[] not null default '{}',
  assigned_to uuid references auth.users (id),
  notes text,
  reported_to_anif_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger compliance_cases_updated_at before update on public.compliance_cases
  for each row execute function public.set_updated_at();

create table public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users (id),
  action text not null,                   -- 'auth.sign_in', 'card.freeze', 'transfer.create', ...
  target_type text,
  target_id text,
  ip inet,
  user_agent text,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_actor_idx on public.audit_log (actor_id, created_at desc);
create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function public.forbid_change();

-- ---------------------------------------------------------------------------
-- Row-level security: customers can read their own rows; nothing else.
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.financial_accounts enable row level security;
alter table public.cards enable row level security;
alter table public.ledger_accounts enable row level security;
alter table public.journal_entries enable row level security;
alter table public.postings enable row level security;
alter table public.transfers enable row level security;
alter table public.devices enable row level security;
alter table public.risk_events enable row level security;
alter table public.alerts enable row level security;
alter table public.compliance_cases enable row level security;
alter table public.audit_log enable row level security;

create policy "own profile" on public.profiles
  for select to authenticated using (id = auth.uid());

create policy "own accounts" on public.financial_accounts
  for select to authenticated using (owner_id = auth.uid());

create policy "own cards" on public.cards
  for select to authenticated using (
    exists (select 1 from public.financial_accounts a where a.id = account_id and a.owner_id = auth.uid())
  );

create policy "own ledger accounts" on public.ledger_accounts
  for select to authenticated using (
    exists (select 1 from public.financial_accounts a where a.id = financial_account_id and a.owner_id = auth.uid())
  );

create policy "own postings" on public.postings
  for select to authenticated using (
    exists (
      select 1 from public.ledger_accounts la
      join public.financial_accounts a on a.id = la.financial_account_id
      where la.id = ledger_account_id and a.owner_id = auth.uid()
    )
  );

create policy "own transfers" on public.transfers
  for select to authenticated using (
    exists (
      select 1 from public.financial_accounts a
      where a.id in (from_account_id, to_account_id) and a.owner_id = auth.uid()
    )
  );

create policy "own devices" on public.devices
  for select to authenticated using (user_id = auth.uid());

create policy "own alerts" on public.alerts
  for select to authenticated using (user_id = auth.uid());

-- The column list hides provider tokens from the browser even on own rows.
revoke select on public.financial_accounts from anon, authenticated;
grant select (id, owner_id, kind, provider, display_name, currency, status, masked_number,
              share_id, frozen_reason, frozen_at, created_at, updated_at)
  on public.financial_accounts to authenticated;
revoke select on public.cards from anon, authenticated;
grant select (id, account_id, network, last4, expiry_month, expiry_year, status, is_virtual,
              daily_limit_minor, frozen_reason, frozen_at, created_at, updated_at)
  on public.cards to authenticated;
revoke all on function public.post_internal_transfer(uuid, uuid, bigint, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.post_internal_transfer(uuid, uuid, bigint, text, uuid, text, text) to service_role;
