-- Create a profile row whenever someone signs up with Supabase Auth.
-- The app passes first_name, last_name and preferred_language as sign-up metadata.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, first_name, last_name, preferred_language)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'first_name', ''), ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'last_name', ''), ''),
    case when new.raw_user_meta_data ->> 'preferred_language' = 'en' then 'en' else 'fr' end
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- System ledger accounts: money held at each provider, fees and suspense.
-- They may go negative because they mirror what the provider holds for us.
insert into public.ledger_accounts (system_code, currency, allow_negative) values
  ('float:partner_bank', 'XAF', true),
  ('float:mtn_cm', 'XAF', true),
  ('float:orange_cm', 'XAF', true),
  ('float:gimacpay', 'XAF', true),
  ('revenue:fees', 'XAF', true),
  ('suspense', 'XAF', true)
on conflict (system_code) do nothing;
