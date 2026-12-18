# SMART ZONE

A multi-category e-commerce and dropshipping platform for Bangladesh and international customers. The storefront is English-only and designed for mobile-first product discovery.

## Current implementation

- Next.js App Router, React, TypeScript and PostgreSQL via Prisma.
- Database-backed product catalogue with draft, published and archived states.
- Public catalogue search and dynamic category filters. Only published products are returned.
- BDT and USD prices stored as integer minor units (poisha/cents).
- Admin authentication with hashed sessions, role-based access, login rate limiting and audit logs.
- Supplier directory and sourcing offers restricted to authorized catalogue/admin roles. Supplier costs are not included in public product responses.
- Customer order creation using database prices, idempotency keys and stock reservations.
- Admin order workflow with controlled status transitions, cancellation safeguards and audit history.
- Stripe test-mode and SSLCommerz sandbox payment foundation, including signed/validated callbacks, duplicate-event handling and reconciliation.

This is an actively developed foundation, not a finished production store. Shipping integrations, complete storefront checkout/cart experience, deployment operations and live payment readiness are not yet approved or complete. Demo prices or test credentials must never be treated as live offers.

## Catalogue API

`GET /api/products` returns published products and the current published category list.

Optional query parameters:

- `q`: case-insensitive search across product name, category and description (maximum 100 characters).
- `category`: exact published category filter (maximum 80 characters); defaults to `All`.

Examples:

```text
/api/products
/api/products?q=headphones
/api/products?category=Electronics
/api/products?q=wireless&category=Electronics
```

The public response is deliberately allow-listed: it includes product identity, description, category, public prices and images, not supplier offers, sourcing costs, inventory records, audit logs or admin data. Database failures return a temporary-unavailable response rather than demo catalogue data.

## Local development

Requirements: Node.js 22, PostgreSQL, and npm.

1. Install locked dependencies with `npm ci`.
2. Configure `DATABASE_URL` in a local environment file using `.env.example` as the template. Never commit real credentials.
3. Apply the committed database migrations with `npx prisma migrate deploy`.
4. Generate the Prisma client with `npm run db:generate`.
5. Start the development server with `npm run dev`.

Useful checks:

```bash
npm run db:validate
npm run typecheck
npm test
npm run lint
npm run build
```

To provision the first administrator, securely provide `ADMIN_EMAIL`, `ADMIN_NAME`, and `ADMIN_PASSWORD` (14–128 characters) to `node scripts/create-admin.mjs`. Supply the password through a secure environment/secret mechanism; do not put it in source control or logs.

## Payment foundation — sandbox/test only

Payment initialization is server-side at `POST /api/payments/initialize`. It requires an `Idempotency-Key` header and an order ID, provider and customer email. The amount and currency are loaded from the stored order; client-supplied prices are not trusted.

- SSLCommerz is limited to BDT and sandbox mode.
- Stripe is limited to USD and test mode.
- Webhook processing verifies provider authenticity and checks merchant reference, amount, currency and stored order total.
- Verified settlement, provider-event deduplication and audit recording are transactional. Browser return URLs never mark an order as paid.
- Retryable Stripe payment failures remain retryable; stale or ambiguous provider states are not treated as successful.
- Expired payment attempts are reconciled against provider state. Unresolved or undocumented states remain pending for later review.

See `docs/payment-release-acceptance.md` and `docs/payment-security-operations.md` for release evidence and operational requirements.

**Live payments are disabled.** Do not use live provider credentials or accept real payments until provider sandbox behavior, infrastructure-level credential-log redaction, HTTPS/webhook deployment, monitoring, operational procedures and independent security review are verified. SSLCommerz v4 transaction-query transport must not be inferred from legacy documentation.

## CI and release policy

GitHub Actions validates locked dependencies, Prisma schema/client generation, fresh PostgreSQL migrations, typechecking, security/integration tests, lint and production build.

Changes are developed on feature branches and reviewed through pull requests. The payment-foundation pull request remains draft and unmerged while production blockers are open. Do not merge or enable live payments without explicit repository-owner approval.
