# Admin access and catalogue API

This document describes the current PostgreSQL-backed Smart Zone admin, catalogue, supplier-sourcing, order, and audit APIs on `feature/payment-foundation`. The browser dashboard at `/admin` supports staff sign-in and operational management. Customer-facing catalogue responses expose only published products and an explicit public-field allowlist; supplier costs and sourcing data remain private to authorized catalog staff.

## Environment

Set `DATABASE_URL` to the PostgreSQL connection string. Apply the reviewed Prisma migrations and generate the Prisma client:

```sh
npm ci
npx prisma validate
npx prisma generate
npx prisma migrate deploy
```

Use a disposable PostgreSQL database for migration and integration-test verification. Do not use `prisma db push` as a production migration strategy.

## Provision the first administrator

Run this command in a trusted deployment environment after the database is ready. Do not commit the credentials or put them in a client-side environment variable:

```sh
ADMIN_EMAIL=admin@example.com \
ADMIN_NAME="Store Administrator" \
ADMIN_PASSWORD="use-a-unique-password-of-at-least-14-characters" \
node scripts/create-admin.mjs
```

The script stores a salted scrypt password hash. Re-running it for the same email resets that account's password and role to ADMIN; protect access to the deployment environment accordingly.

## Admin dashboard

Open `/admin` to sign in. The dashboard provides authenticated admin access and management views for catalogue products and orders. Product creation starts in DRAFT; publication is an explicit privileged action. Order status changes are controlled by the server-side workflow, with inventory and audit handling enforced by the API. Supplier sourcing is exposed through protected APIs and must not be treated as public storefront data.

## Authentication endpoints

- `POST /api/admin/auth/login` — accepts JSON `{ "email": "...", "password": "..." }`; sets a 12-hour, HttpOnly, SameSite=Strict session cookie.
- `POST /api/admin/auth/logout` — revokes the current session and clears the cookie.
- `GET /api/admin/auth/me` — returns the authenticated user or 401.

Session tokens are random, stored only as SHA-256 hashes in `AdminSession`, and checked against expiry, revocation, and active user status on each request. Passwords use Node.js scrypt. Failed logins are throttled in PostgreSQL by a SHA-256 key derived from the normalized email and the client IP supplied by the trusted reverse proxy (`X-Real-IP`). Five failed attempts within 15 minutes trigger a 15-minute block; a successful login clears that key. Responses use HTTP 429 with `Retry-After` while blocked. Configure the proxy to overwrite `X-Real-IP`; without that header, attempts are still throttled per account but not separated by client IP. Verify this behavior in the actual hosting environment and do not trust client-supplied forwarding headers.

## Product and public catalogue endpoints

Only ADMIN and CATALOG_MANAGER roles can access product administration endpoints:

- `GET /api/admin/products` — returns admin product records with prices serialized as integer minor-unit strings.
- `POST /api/admin/products` — creates a DRAFT product and its initial BDT or USD price.
- `PATCH /api/admin/products/:id` — updates supported product fields and/or publication status.
- `GET /api/products` — returns only PUBLISHED products, with bounded search/category filters and an explicit public response selection.

Public product responses include product identity, descriptive fields, prices, and image metadata only. Supplier offers, sourcing costs, inventory internals, audit records, user data, and authentication data are not selected for public responses. Keep this allowlist explicit when extending the API.

## Supplier and sourcing endpoints

ADMIN and CATALOG_MANAGER users can manage supplier records and private sourcing offers:

- `GET /api/admin/suppliers` — lists suppliers and offer counts; it does not return supplier unit costs.
- `POST /api/admin/suppliers` — creates a supplier with a required name and optional contact email and HTTP(S) website.
- `PATCH /api/admin/suppliers/:id` — updates supplier name, contact details, website, or active status. Suppliers are deactivated rather than deleted so historical sourcing references remain intact.
- `GET /api/admin/supplier-offers` — lists sourcing offers; optional `productId` and `supplierId` filters are supported. This endpoint includes supplier unit costs and is restricted to catalog staff.
- `POST /api/admin/supplier-offers` — records a product/supplier SKU, unit cost in integer minor units, currency, and optional estimated lead time. Offers can only be attached to an existing product and active supplier. Duplicate supplier SKUs for one supplier return HTTP 409.

Supplier creation, supplier updates, and sourcing-offer creation are written to the audit log in the same database transaction as the mutation. Audit metadata intentionally excludes unit cost values. These endpoints are private admin APIs; supplier and sourcing data are not exposed by public catalogue endpoints.

## Order management

Customer orders are created through the public order API. Protected admin order endpoints provide bounded listing/search/filtering and order detail, with controlled status transitions. Cancellation and stock-reservation release are handled transactionally; duplicate cancellation and invalid transitions are rejected. Payment status is independent from fulfillment status and must not be set to PAID by an admin status change or browser redirect; only verified provider settlement may mark an order paid.

## Audit logging

Sensitive administrative mutations and authentication events write server-side `AuditLog` records. Audit metadata is deliberately limited: it must not contain passwords, session tokens, supplier unit costs, payment credentials, full request bodies, or provider secrets. Supplier-offer audit records omit cost values. `GET /api/admin/audit-logs` is restricted to ADMIN users and supports bounded cursor pagination and exact filters. Protect audit responses and backups because records can contain operational metadata, including request IP and user-agent information.

## Request and deployment hardening

JSON mutation endpoints use streaming bounded request-body reads and return HTTP 413 when configured limits are exceeded. Application limits do not replace request-size limits at the hosting platform, reverse proxy, or load balancer.

Before exposing admin login publicly:
- Configure HTTPS at the deployment edge and verify secure cookies in production.
- Configure a trusted reverse proxy to overwrite `X-Real-IP`; validate the observed address and login throttling from the deployed environment.
- Apply hosting/reverse-proxy request-size limits consistent with application limits.
- Restrict direct database access and backups.
- Define audit retention, export, monitoring, and alerting controls.
- Perform deployment-specific security testing and an independent review.

The repository CI verifies locked dependencies, Prisma schema/client generation, fresh PostgreSQL migrations, typecheck, security tests, lint, and production build. CI does not prove deployment configuration, provider behavior, or infrastructure logging controls. Payment processing remains sandbox/test-only; live payments are disabled pending the separate payment release-acceptance checklist.
