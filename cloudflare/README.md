# Tasbeha: free Cloudflare alternative

This is a separate candidate, not a deployed production store. Existing Vercel files remain intact.

## What it includes
- Existing Arabic storefront and admin UI, responsive product pages and sitemap.
- D1-backed catalog, image uploads and manually confirmed WhatsApp order ledger.
- Server-side authorization, revocable 30-minute sessions, same-origin mutations, login throttling, catalog revision conflict checks.
- Browser-side image resizing and WebP compression (up to 1 MB stored).
- No automatic payments. WhatsApp opens a draft; an order is recorded only when the owner confirms it manually.

## Local checks
Run npm ci, then node cloudflare/test-local.cjs. The test explicitly uses local D1 and a synthetic admin token; it does not deploy or contact a Cloudflare account. Also run npm test and node cloudflare/build.cjs.

## Deployment checklist (not performed)
1. Create a Cloudflare account on Workers Free. Review the current terms and limits; do not activate Workers Paid, add a card, or enable paid services.
2. Create a separate D1 database for the intended environment. Replace the all-zero database_id in wrangler.jsonc with its real ID. Apply cloudflare/migrations using Wrangler with an explicitly chosen environment. The all-zero ID is a placeholder, not a usable remote database.
3. Generate a random 32-byte token as 64 hexadecimal characters using a trusted password generator. Keep the token private in a password manager. Set ADMIN_TOKEN_SHA256 to the SHA-256 of the lowercase token using Cloudflare's encrypted secret management, never commit or paste the token into Git. The token is the admin login password; arbitrary human passwords are not supported.
4. Test on an isolated Preview and its own D1 binding first. Enable Git integration only for the explicitly approved repository and branches; Preview URLs are public by default. Do not connect or deploy the production environment without approval.
5. Verify real account CPU, requests and D1 quotas, image upload, authentication, cross-device save, order workflow, backups and restoration before inviting customers. Free plans have limits and no uptime guarantee. Use a domain already owned if desired; buying a domain or taking online card payments can cost money independently.
6. Export D1 data regularly and keep backups outside the service. Review data privacy and retention for real orders. Do not put customer data, tokens, or unpublished supplier photos in Git.
