This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
# banking

## Security configuration

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Project URL, from Supabase **Project Settings > Data API**. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes | The `sb_publishable_…` key. `NEXT_PUBLIC_SUPABASE_ANON_KEY` is accepted too. |
| `SUPABASE_SECRET_KEY` | Yes | The `sb_secret_…` key, server only. `SUPABASE_SERVICE_ROLE_KEY` is accepted too. Never prefix it with `NEXT_PUBLIC_`. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | For linking demo banks | Plaid sandbox credentials. |
| `SANDBOX_MODE` | No | `true` shows an "Add test funds" button on My Banks and, on non-production deployments, demo accounts on the sign-in page. Set it for the **Preview** environment in Vercel only. |
| `ALLOW_DEMO_ACCOUNTS` | No | `true` turns on demo accounts on any deployment, production included. For testing only: delete it before launch. |
| `DEMO_EMAIL_DOMAIN` | No | Domain of the demo users' emails. Default `demo.bissobesse.test`. |
| `TOKEN_ENCRYPTION_KEY` | Yes in production | 32 random bytes, base64. Encrypts provider access tokens at rest (AES-256-GCM). Generate with `openssl rand -base64 32`. Keep it out of the database and back it up: losing it means relinking banks. |

Rules for contributors:

- Every export of a `"use server"` file is a public endpoint. Read the user from the session (`getLoggedInUser`) and never trust a user or bank ID sent by the browser.
- Data access without checks lives in `lib/server/` and must not be imported from client components or re-exported from server actions.
- Provider tokens are always stored encrypted.

## Supabase database (replacing Appwrite)

The schema lives in `supabase/migrations/`, applied in file-name order:

1. `20261207000000_core_schema.sql`: profiles, accounts (bank, card, MTN MoMo, Orange Money, savings), cards, a double-entry ledger, transfers, devices, risk events, alerts, compliance cases and an append-only audit log, all with row-level security.
2. `20261207000100_auth_profile_and_system_accounts.sql`: creates a profile on sign-up and adds the system ledger accounts.
3. `20261207000200_deposits.sql`: `post_deposit(...)`, which credits an account from a system account (sandbox test funds, demo balances).
4. `20261213000000_data_api_grants.sql`: explicit table grants. Supabase projects created after 30 May 2026 no longer grant new tables to the API roles, so without this file every query fails with "permission denied" and nobody can sign in. It also creates missing profiles for users who signed up before the schema existed. Safe to run more than once.
5. `20261213000100_risk_holds.sql`: held transfers for the fraud rules (`create_held_transfer`, `release_held_transfer`, `cancel_held_transfer`).
6. `20261213000200_rails_currencies_iso20022.sql`: a `currencies` table (minor units per currency), `rail_operations` for mobile money and other outside rails, in-flight ledger accounts, and `payment_messages` for ISO 20022 pacs.008 messages.

Apply them one of two ways:

- **SQL editor:** in the Supabase dashboard open **SQL Editor > New query**, paste the first file, run it, then do the same with each following file, in order. Files 1 to 3 fail if run twice ("already exists"); if that happens, that file is already applied, so move on to the next.
- **CLI:** `npx supabase login`, then `npx supabase init` (keep the existing folder), `npx supabase link --project-ref <your project ref>`, and `npx supabase db push`.

Key rules the schema enforces:

- Amounts are `bigint` in minor units (for XAF, 1 = 1 FCFA).
- Every journal entry must balance to zero; postings, journal entries, risk events and the audit log cannot be edited or deleted.
- Browsers can only read their own rows and never see provider tokens. All writes go through the server with the service role key.
- `post_internal_transfer(...)` moves money atomically, with an idempotency key, an ownership check and a no-overdraft check. Only the service role can call it.

### Supabase Auth settings

- **Authentication > URL Configuration:** set **Site URL** to your Vercel domain and add `https://<your-domain>/auth/callback` (and `http://localhost:3000/auth/callback` for local work) to **Redirect URLs**. Sign-up confirmation links land there.
- Email confirmation is on by default; new users must click the link before they can sign in.

### Two-step sign-in and devices

- Users turn on two-step sign-in (an authenticator app, TOTP) under **Security**. Supabase enables TOTP MFA on every project by default.
- Once it is on, the proxy sends a signed-in user to `/mfa` until they enter a code.
- Sending money requires a session that passed two-step sign-in.
- Each sign-in records the device (a random httpOnly cookie, stored hashed). A new device creates a risk event and an alert. Users can remove devices and sign out all other sessions.

## Demo accounts

Demo accounts are on when `ALLOW_DEMO_ACCOUNTS=true` (any deployment, production included: **delete it before launch**), or on sandbox previews (`SANDBOX_MODE=true` and `VERCEL_ENV` is not `production`). While they are on, the sign-in page lists demo users. One click creates the user if needed (email already confirmed), opens its accounts with opening balances in FCFA, and signs in. Balances are seeded once per account, so clicking again does not add more money.

| User | Email | Accounts and opening balances |
| --- | --- | --- |
| Amina Ngono (Yaoundé) | `amina@demo.bissobesse.test` | Compte courant 750 000 FCFA, MTN MoMo 85 000 FCFA |
| Paul Mbarga (Douala) | `paul@demo.bissobesse.test` | Compte courant 1 200 000 FCFA, Épargne 2 500 000 FCFA |
| Fatou Bello (Garoua) | `fatou@demo.bissobesse.test` | Orange Money 45 000 FCFA |

Password for all of them: `Sandbox-Demo-2026!` (once a demo user exists, the normal sign-in form works too). While demo accounts are on, demo users may send money without two-step sign-in, so transfers between them can be tried right away. Demo users can only send to, and receive from, other demo users, so demo money never reaches a real customer.

Guards: while demo accounts are off the demo buttons are hidden, `signInAsDemo` refuses, and sign-in with a demo email is refused even if the users exist in the database. Sign-up with a demo email is always refused. The money is ledger entries against the `float:partner_bank` system account, not real money.

### Fraud rules v1

Every outgoing transfer is scored before money moves (`lib/risk-rules.ts`, tested in `tests/risk-rules.test.ts`; run `npm test`). Limits are in FCFA in `RISK_LIMITS`.

| Rule | Trigger | Response |
| --- | --- | --- |
| Velocity (count) | More than 5 transfers in 60 minutes | Hold |
| Velocity (amount) | More than 500 000 FCFA sent in 60 minutes | Hold |
| Large amount | Above 200 000 FCFA, or 5x the account's 30-day average | Hold |
| New device | Over 50 000 FCFA from a device first seen under 24 hours ago | Hold |
| New recipient | First transfer to someone, over 100 000 FCFA | Step-up (a hold when combined with other signals) |
| Mule pattern | Money from 3+ senders in 24 hours, then 80%+ of the balance sent out | Freeze the account and open a compliance case |
| Removed device or 5+ wrong two-step codes in an hour | | Block |

- **Hold:** the transfer is saved as `held` and no money moves. The user confirms it with a fresh code (or cancels) under Security.
- **Freeze:** the account is frozen and the transfer stopped; only a compliance review can lift an automatic freeze.
- Every decision is stored in `risk_events`, every response raises an alert, and all of it is in the audit log.
- Users can freeze their own account instantly on My Banks and unfreeze it with a code.

## Payment rails (mobile money, GIMAC, PAPSS)

Every outside payment network sits behind one adapter interface (`lib/rails/types.ts`), so the ledger, the fraud rules and the screens don't depend on any one provider. The **Mobile Money** page adds money from a wallet (collection) or sends money to a wallet (payout).

How money moves:

1. The ledger records the operation first. A payout moves the money from the customer to an `inflight:<provider>` account at once, so it can't be spent twice.
2. The adapter calls the provider, using our operation ID as its idempotency key.
3. When the provider confirms, `complete_rail_operation` settles it: a successful payout moves to the provider's float, and a failed payout gives the money back. Collections credit the customer only once the provider confirms.
4. Provider callbacks arrive at `/api/rails/<provider>/webhook/<operation id>`. The body is never trusted: a callback only makes the server ask the provider for the real status. Users can also press **Check status**.

Payouts go through the fraud rules like transfers. When a rule asks for a step-up, the user types a fresh authenticator code in the same form.

| Provider | Status | Environment variables |
| --- | --- | --- |
| Sandbox (test only) | On when `SANDBOX_MODE=true`. Numbers ending 0000 fail, 1111 stay pending until a status check, anything else succeeds. | `SANDBOX_MODE` |
| MTN MoMo | Collections (request to pay) and payouts (disbursement) | `MTN_MOMO_BASE_URL` (`https://sandbox.momodeveloper.mtn.com` for the sandbox), `MTN_MOMO_TARGET_ENV` (`sandbox` or `mtncameroon`), `MTN_MOMO_CURRENCY` (optional; the sandbox only accepts EUR), `MTN_MOMO_COLLECTION_SUBSCRIPTION_KEY`, `MTN_MOMO_COLLECTION_API_USER`, `MTN_MOMO_COLLECTION_API_KEY`, and the same three with `DISBURSEMENT` for payouts |
| Orange Money | Collections through Orange Web Payment (the customer approves on Orange's page). Payouts need the Orange Cameroon merchant API. | `ORANGE_MONEY_AUTH_HEADER` (the "Basic ..." header from the Orange Developer dashboard), `ORANGE_MONEY_MERCHANT_KEY`, `ORANGE_MONEY_CURRENCY` (`OUV` on Orange's test environment), `ORANGE_MONEY_BASE_URL` (optional) |
| GIMACPAY | Listed, needs the partner bank's GIMAC connection | |
| PAPSS | Listed, needs a PAPSS participant bank | |

`APP_URL` (optional) sets the public address used for callbacks and return pages; on Vercel it is worked out automatically. `INSTITUTION_BIC` (optional) is used as our agent in ISO 20022 messages.

All provider keys are server-only: never prefix them with `NEXT_PUBLIC_`.

### Currencies and ISO 20022

- Amounts are integers in each currency's minor units (`lib/currency.ts`, mirrored by the `currencies` table): XAF and XOF have none, NGN, GHS, KES, ZAR, JMD, BBD and TTD have two.
- Every completed internal transfer, payout and confirmed collection gets an ISO 20022 `pacs.008.001.08` message (`lib/iso20022/pacs008.ts`), stored in `payment_messages` with its UETR. This is the format PAPSS uses. Validate it against the scheme's own usage guidelines before connecting to PAPSS.

