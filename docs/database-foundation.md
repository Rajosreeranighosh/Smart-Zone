# Database foundation

SMART ZONE uses PostgreSQL as the planned persistent store and Prisma ORM for schema management.

## Setup (after provisioning PostgreSQL)

1. Copy `.env.example` to `.env` and set a private PostgreSQL connection string.
2. Install the Prisma CLI and client versions pinned by the project maintainers.
3. Run Prisma schema validation and generate the client.
4. Create and review a development migration before applying it to any shared database.

No production database URL, password, or migration is committed in this repository.

## Data model decisions

- Product prices use integer minor units in `BigInt`: poisha for BDT and cents for USD. Never store binary floating-point money.
- Product publication state is explicit; new records default to DRAFT.
- Product images and variants are separate records.
- Inventory is tracked separately from catalogue copy and supports product-level or variant-level stock.
- Supplier offers contain private unit costs. They must only be queried in server-side, authorized admin/operations code and must never be included in public product DTOs or storefront API responses.
- Admin users have explicit roles. Authentication and role enforcement must be implemented before exposing any write endpoint.
- Admin session tokens are represented by hashes, not raw bearer tokens. Session issuance, rotation, cookie policy, CSRF protection, and revocation remain part of the authentication milestone.

## Current limitation

The existing storefront and `GET /api/products` still use the sample in-memory catalogue. This schema is a foundation only; it does not connect a live database or replace sample data yet.
