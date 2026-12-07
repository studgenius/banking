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
| `SANDBOX_MODE` | No | `true` shows an "Add test funds" button on My Banks, so transfers can be tried. Never set it in a real deployment. |
| `TOKEN_ENCRYPTION_KEY` | Yes in production | 32 random bytes, base64. Encrypts provider access tokens at rest (AES-256-GCM). Generate with `openssl rand -base64 32`. Keep it out of the database and back it up: losing it means relinking banks. |

Rules for contributors:

- Every export of a `"use server"` file is a public endpoint. Read the user from the session (`getLoggedInUser`) and never trust a user or bank ID sent by the browser.
- Data access without checks lives in `lib/server/` and must not be imported from client components or re-exported from server actions.
- Provider tokens are always stored encrypted.

## Supabase database (replacing Appwrite)

The schema lives in `supabase/migrations/`, applied in file-name order:

1. `20261207000000_core_schema.sql`: profiles, accounts (bank, card, MTN MoMo, Orange Money, savings), cards, a double-entry ledger, transfers, devices, risk events, alerts, compliance cases and an append-only audit log, all with row-level security.
2. `20261207000100_auth_profile_and_system_accounts.sql`: creates a profile on sign-up and adds the system ledger accounts.

Apply them one of two ways:

- **SQL editor:** in the Supabase dashboard open **SQL Editor > New query**, paste the first file, run it, then do the same with the second.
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
