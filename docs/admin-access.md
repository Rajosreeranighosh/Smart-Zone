# Admin access and catalogue API

This milestone provides server-side admin access plus a protected browser dashboard at `/admin`. The dashboard supports staff sign-in, product creation as DRAFT, product status changes, and an ADMIN-only recent audit-log view. The public storefront catalogue still uses sample in-memory data and is not yet connected to PostgreSQL.

## Environment

Set `DATABASE_URL` to the PostgreSQL connection string. Apply the Prisma schema to the database before using the admin endpoints:

```sh
npm install
npx prisma validate
npx prisma generate
npx prisma db push
```

For production, use reviewed Prisma migrations rather than relying on `db push` for ongoing schema changes.

## Provision the first administrator

Run this command in a trusted deployment environment after the database is ready. Do not commit the credentials or put them in a client-side environment variable:

```sh
ADMIN_EMAIL=admin@example.com \
ADMIN_NAME="Store Administrator" \
ADMIN_PASSWORD="use-a-unique-password-of-at-least-14-characters" \
node scripts/create-admin.mjs
```

The script stores a salted scrypt password hash. Re-running it for the same email resets that account's password and role to ADMIN; protect access to the deployment environment accordingly.

## Admin dashboard\n\nOpen `/admin` to sign in. The dashboard loads the authenticated profile from `GET /api/admin/auth/me`, shows catalogue counts, lets ADMIN and CATALOG_MANAGER users create products and change product status, and exposes recent audit records to ADMIN users only. New products remain DRAFT until explicitly published. The dashboard is a management interface, not a customer checkout or order-management system.\n\n## Authentication endpoints

- `POST /api/admin/auth/login` — accepts JSON `{ "email": "...", "password": "..." }`; sets a 12-hour, HttpOnly, SameSite=Strict session cookie.
- `POST /api/admin/auth/logout` — revokes the current session and clears the cookie.
- `GET /api/admin/auth/me` — returns the authenticated user or 401.

Session tokens are random, stored only as SHA-256 hashes in `AdminSession`, and checked against expiry, revocation, and active user status on each request. Passwords use Node.js scrypt. Failed logins are throttled in PostgreSQL by a SHA-256 key derived from the normalized email and the client IP supplied by the trusted reverse proxy (`X-Real-IP`). Five failed attempts within 15 minutes trigger a 15-minute block; a successful login clears that key. Responses use HTTP 429 with `Retry-After` while blocked. Configure the proxy to overwrite `X-Real-IP`; without that header, attempts are still throttled per account but not separated by client IP.

## Product administration endpoints

Only ADMIN and CATALOG_MANAGER roles can access these endpoints:

- `GET /api/admin/products` — returns up to 100 products, with prices serialized as integer minor-unit strings.
- `POST /api/admin/products` — creates a DRAFT product and its initial BDT or USD price. Supply `name`, `description`, `category`, `amountMinor` (integer), and `currency`; `slug` is optional.
- `PATCH /api/admin/products/:id` — updates name, description, category, and/or status.

Supplier offers and supplier costs are deliberately excluded from API selections and responses. New products start as DRAFT; publishing is an explicit status change.

## Supplier and sourcing endpoints

ADMIN and CATALOG_MANAGER users can manage supplier records and private sourcing offers:

- `GET /api/admin/suppliers` — lists up to 200 suppliers and offer counts; it does not return supplier unit costs.
- `POST /api/admin/suppliers` — creates a supplier with a required name and optional contact email and HTTP(S) website.
- `PATCH /api/admin/suppliers/:id` — updates supplier name, contact details, website, or active status. Suppliers are deactivated rather than deleted so historical sourcing references remain intact.
- `GET /api/admin/supplier-offers` — lists up to 200 sourcing offers; optional `productId` and `supplierId` filters are supported. This endpoint includes supplier unit costs and is restricted to catalog staff.
- `POST /api/admin/supplier-offers` — records a product/supplier SKU, unit cost in integer minor units, currency, and optional estimated lead time. Offers can only be attached to an existing product and active supplier. Duplicate supplier SKUs for one supplier return HTTP 409.

Supplier creation, supplier updates, and sourcing-offer creation are written to the audit log in the same database transaction as the mutation. Audit metadata intentionally excludes unit cost values. These endpoints are private admin APIs; supplier and sourcing data are not exposed by public catalogue endpoints.

## Audit logging

Product creation and updates now write server-side `AuditLog` records containing the acting user, action, product ID, changed field names, timestamp, and limited request context (trusted `X-Real-IP` and a truncated user-agent). Passwords, session tokens, supplier costs, and full request bodies are not recorded. Audit rows remain after an administrator is deleted; the actor reference becomes null. The migration is `20261130210000_add_audit_logs`.

`GET /api/admin/audit-logs` is now available to ADMIN users only. It supports cursor pagination (`limit` 1–100 and `cursor`) and exact `action` / `entityType` filters. It returns actor identity and request IP/user-agent metadata; protect this endpoint and its responses accordingly. Login successes, failed credential attempts (including the attempt that triggers a rate-limit block), logout, product creation, and product updates are recorded. Repeated requests during an active login block are deliberately not logged individually to prevent audit-log flooding. Login session creation and its success event, logout session revocation and its event, and product mutations and their events are committed atomically. The dashboard currently displays the latest 50 audit records. Advanced filtering, cursor-based paging controls, retention policy, export, and alerting remain future work. Restrict direct database access and backups because audit records can contain operational metadata.

## Production hardening still required

Before exposing admin login publicly, add audit coverage for other sensitive actions, define retention and export controls, add security monitoring and alerting, and perform deployment-specific trusted-proxy validation. Automated unit tests cover the current authentication primitives and login/logout route behavior, but a production database integration test suite is still required. Configure HTTPS at the deployment edge and apply the new `login_rate_limits` table using the included SQL migration after the existing Prisma tables are provisioned (or sync the complete Prisma schema during initial development setup). The repository still has no complete baseline migration history, no production database has been provisioned, and this foundation has not been penetration-tested.
