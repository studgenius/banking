-- Explicit Data API grants.
--
-- Supabase projects created after 30 May 2026 (and every project from
-- 30 October 2026) no longer grant new tables in "public" to anon,
-- authenticated or service_role automatically. Without these grants every
-- query from the app fails with "permission denied" (42501), so sign-in
-- fails even with the right password. Safe to run more than once, and safe
-- on older projects that still have the old default grants.

grant usage on schema public to anon, authenticated, service_role;

-- The server (secret key) reads and writes everything. Row-level security does
-- not apply to service_role; the append-only triggers still do.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Signed-in browsers may only READ, and row-level security limits them to
-- their own rows. financial_accounts and cards keep the column-level grants
-- from the core schema, so provider tokens stay hidden.
grant select on public.profiles, public.ledger_accounts, public.postings, public.transfers,
                public.devices, public.alerts, public.ledger_balances
  to authenticated;

-- Server-only ledger functions.
grant execute on function public.post_internal_transfer(uuid, uuid, bigint, text, uuid, text, text) to service_role;
grant execute on function public.post_deposit(uuid, bigint, text, uuid, text, text) to service_role;

-- Users who signed up before the schema existed have no profile row, which
-- made sign-in fail. Create the missing ones.
insert into public.profiles (id, first_name, last_name, preferred_language)
select u.id,
       coalesce(nullif(u.raw_user_meta_data ->> 'first_name', ''), ''),
       coalesce(nullif(u.raw_user_meta_data ->> 'last_name', ''), ''),
       case when u.raw_user_meta_data ->> 'preferred_language' = 'en' then 'en' else 'fr' end
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);
