# Tasbeha: Cloudflare Free preview

This branch is a separate review environment. It does not deploy the existing Vercel production store. Cloudflare Preview URLs are public by default; use synthetic data only.

## Included
- Arabic storefront, responsive product pages and admin dashboard.
- D1-backed catalog, image uploads and a manually confirmed WhatsApp order ledger.
- Server-side authorization, revocable 30-minute sessions, origin checks, login throttling and catalog revision checks.
- Browser-side image compression, up to 1 MB stored.
- WhatsApp opens a draft; no automatic card payments or automatic order confirmation.

## Local checks
Run `npm ci`, `npm test`, and `npm run test:cloudflare`. The latter uses a local Worker/D1 simulator and synthetic credentials. Build with `npm run build:cloudflare`.

## Preview deployment
The `previews` block in `wrangler.jsonc` binds only the dedicated review D1 database. The top-level database ID is intentionally a placeholder; never run `wrangler deploy` for this review branch.
Use an authorized Wrangler login with account read, Workers Scripts Write and D1 Write only. Run `npx wrangler preview --name tasbeha-review --worker-name tasbeha-free-review --ignore-base-config` from the repository root. Log out with `npx wrangler logout` when finished.
The preview requires the `ADMIN_TOKEN_SHA256` secret set in the Preview, not in source control. It is the SHA-256 of the lowercase 64-character random hexadecimal admin token. Keep the token in a trusted password manager; never commit it. Rotate the preview secret if the token is lost or exposed.
For schema changes, use a separate local Wrangler config with the dedicated preview D1 ID and `cloudflare/migrations` as the migrations directory. Verify the target before applying `wrangler d1 migrations apply tasbeha-free-review --remote --config <preview-migration-config>`. Do not target production.

## Before real customers
This preview is not production. Check Cloudflare Free request/CPU/D1 limits, test mobile and real workflows, and plan backups and privacy. A custom domain or card payment processing can cost extra. GitHub changes do not deploy automatically; preview deployment is manual.
