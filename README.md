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
| `TOKEN_ENCRYPTION_KEY` | Yes in production | 32 random bytes, base64. Encrypts provider access tokens at rest (AES-256-GCM). Generate with `openssl rand -base64 32`. Keep it out of the database and back it up: losing it means relinking banks. |

Rules for contributors:

- Every export of a `"use server"` file is a public endpoint. Read the user from the session (`getLoggedInUser`) and never trust a user or bank ID sent by the browser.
- Data access without checks lives in `lib/server/` and must not be imported from client components or re-exported from server actions.
- Existing plain-text access tokens keep working and are read as-is; new links are stored encrypted.

## Setting up Appwrite

1. Create a project at [cloud.appwrite.io](https://cloud.appwrite.io) and note its project ID and endpoint.
2. Under **Overview > Integrations > API keys**, create a key with the `databases`, `collections`, `attributes`, `indexes`, `documents`, `users` and `sessions` scopes.
3. Run `APPWRITE_ENDPOINT=... APPWRITE_PROJECT=... APPWRITE_API_KEY=... node scripts/setup-appwrite.mjs`. It creates the database, collections and indexes and prints the env vars.
4. Put those env vars, plus the Plaid, Dwolla and `TOKEN_ENCRYPTION_KEY` vars, in `.env.local` and in Vercel for both Production and Preview.

The build itself needs no env vars; missing ones only fail at request time.
