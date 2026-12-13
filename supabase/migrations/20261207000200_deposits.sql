-- Credits a customer account from a system account (for example money that
-- arrived at a mobile money provider or, in sandbox mode, test funds).
-- Server only, like post_internal_transfer.
create or replace function public.post_deposit(
  p_to_account uuid,
  p_amount_minor bigint,
  p_idempotency_key text,
  p_created_by uuid,
  p_source_system_code text default 'float:partner_bank',
  p_note text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_existing uuid;
  v_source public.ledger_accounts;
  v_target public.ledger_accounts;
  v_entry uuid;
  v_transfer uuid;
begin
  if p_amount_minor <= 0 then
    raise exception 'amount must be positive';
  end if;

  select id into v_existing from public.transfers where idempotency_key = p_idempotency_key;
  if found then
    return v_existing;
  end if;

  if not exists (select 1 from public.financial_accounts where id = p_to_account and status = 'active') then
    raise exception 'destination account is not active';
  end if;

  select * into v_source from public.ledger_accounts where system_code = p_source_system_code;
  select * into v_target from public.ledger_accounts where financial_account_id = p_to_account;
  if v_source.id is null or v_target.id is null then
    raise exception 'ledger account missing';
  end if;
  if v_source.currency <> v_target.currency then
    raise exception 'currency mismatch';
  end if;

  insert into public.journal_entries (kind, description, idempotency_key, created_by)
  values ('deposit', p_note, p_idempotency_key, p_created_by)
  returning id into v_entry;

  insert into public.postings (entry_id, ledger_account_id, amount_minor, currency) values
    (v_entry, v_source.id, -p_amount_minor, v_source.currency),
    (v_entry, v_target.id, p_amount_minor, v_target.currency);

  insert into public.transfers (from_account_id, to_account_id, amount_minor, currency, status, rail,
                                note, journal_entry_id, idempotency_key, created_by)
  values (null, p_to_account, p_amount_minor, v_target.currency, 'completed', 'bank',
          p_note, v_entry, p_idempotency_key, p_created_by)
  returning id into v_transfer;

  return v_transfer;
end $$;

revoke all on function public.post_deposit(uuid, bigint, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.post_deposit(uuid, bigint, text, uuid, text, text) to service_role;
