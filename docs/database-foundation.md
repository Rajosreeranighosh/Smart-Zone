# Database setup and migrations

SMART ZONE uses PostgreSQL with Prisma. The storefront catalogue API and product detail pages read published products from this database; the admin workspace manages catalogue and supplier records.

## Requirements

- PostgreSQL 14 or newer.
- Node.js version supported by the project and npm.
- A private PostgreSQL connection string configured as `DATABASE_URL`.

## Fresh database setup

1. Provision an empty PostgreSQL database with a dedicated application user.
2. Copy `.env.example` to `.env` for local development and set `DATABASE_URL`. Keep credentials out of Git.
3. Install dependencies with `npm ci`.
4. Validate the Prisma schema and generate the client:

   ```sh
   npm run db:validate
   npm run db:generate
   ```

5. Apply the committed migrations in order:

   ```sh
   npx prisma migrate deploy
   ```

6. Create the first administrator using the documented `ADMIN_EMAIL`, `ADMIN_NAME`, and `ADMIN_PASSWORD` environment variables and `npm run admin:create` (if running the script directly, use `node scripts/create-admin.mjs`).

The migration history starts with `20261130190000_init`, which creates the core users, sessions, products, prices, images, variants, inventory, suppliers, and supplier offers. The following migrations add login rate limiting and audit logs. Do not remove or reorder migrations after they have been applied to a shared database.

## Development workflow

For schema changes, update `prisma/schema.prisma`, create a named migration against a disposable development database with `npx prisma migrate dev --name <change-name>`, review the generated SQL, and commit both the schema and migration. Never use `migrate dev` against production.

For staging and production deployments, run `npx prisma migrate deploy` as a controlled release step before routing traffic to code that depends on the new schema. Back up production data before applying schema changes.

## Data model and security decisions

- Product prices and supplier costs use integer minor units in `BigInt`: poisha for BDT and cents for USD. Never store binary floating-point money.
- New products default to DRAFT; only PUBLISHED products are returned by the public catalogue.
- Product images and variants are separate records.
- Inventory is tracked separately from catalogue copy and supports product-level or variant-level stock.
- Supplier offers contain private unit costs. They must only be queried by authorized server-side admin/operations code and must never be included in public product DTOs or storefront API responses.
- Admin users have explicit roles. Mutating admin endpoints enforce same-origin checks and role authorization.
- Admin session tokens are stored as hashes, not raw bearer tokens. Sessions expire and can be revoked.
- Audit records are written transactionally with the admin mutations they describe. Application audit logs are not a substitute for database backups or independent security monitoring.

## Current deployment status

The repository contains the schema and ordered migration history, but no production database has been provisioned or migrated as part of this work. Configure database credentials through the deployment platform's secret manager; never commit a live database URL or password.
