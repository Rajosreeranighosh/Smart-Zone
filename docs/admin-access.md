# Admin access and catalogue API

This milestone adds the server-side foundations for admin access. It does not create a public admin dashboard or connect the public storefront catalogue to PostgreSQL.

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

## Authentication endpoints

- `POST /api/admin/auth/login` — accepts JSON `{ "email": "...", "password": "..." }`; sets a 12-hour, HttpOnly, SameSite=Strict session cookie.
- `POST /api/admin/auth/logout` — revokes the current session and clears the cookie.
- `GET /api/admin/auth/me` — returns the authenticated user or 401.

Session tokens are random, stored only as SHA-256 hashes in `AdminSession`, and checked against expiry, revocation, and active user status on each request. Passwords use Node.js scrypt.

## Product administration endpoints

Only ADMIN and CATALOG_MANAGER roles can access these endpoints:

- `GET /api/admin/products` — returns up to 100 products, with prices serialized as integer minor-unit strings.
- `POST /api/admin/products` — creates a DRAFT product and its initial BDT or USD price. Supply `name`, `description`, `category`, `amountMinor` (integer), and `currency`; `slug` is optional.
- `PATCH /api/admin/products/:id` — updates name, description, category, and/or status.

Supplier offers and supplier costs are deliberately excluded from API selections and responses. New products start as DRAFT; publishing is an explicit status change.

## Production hardening still required

Before exposing admin login publicly, add a distributed login rate limiter, deployment-specific trusted-origin/CSRF validation, security monitoring and alerting, and automated auth/authorization tests. Configure HTTPS at the deployment edge. This foundation has not yet been penetration-tested, and no production database has been provisioned or migrated by this repository change.
