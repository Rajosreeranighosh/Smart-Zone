# SMART ZONE

SMART ZONE is a multi-category dropshipping and e-commerce platform for customers in Bangladesh and international markets.

## Product goals

- English-only, responsive, mobile-first storefront.
- Multi-category product catalogue with search and category filtering.
- Bangladesh pricing in BDT and international pricing in USD.
- Persistent catalogue, inventory, customer orders and admin operations.
- Private supplier directory and sourcing costs for authorized staff only.
- Secure admin access, role-based permissions and audit logging.
- Provider-based payment processing, initially restricted to sandbox/test mode.

## Technology

- Next.js App Router
- React 19
- TypeScript
- PostgreSQL
- Prisma ORM
- Vitest
- GitHub Actions (Node.js 22)

## Implemented application areas

The current development branch includes code for:

- Public product catalogue and product detail pages.
- Admin login/session handling, role checks and login rate limiting.
- Product management and supplier/sourcing management APIs.
- Public checkout and order creation with server-side price lookup, idempotency and transactional stock reservation.
- Admin order listing and controlled order status updates.
- Audit logging for sensitive administrative and order operations.
- Payment-attempt/event persistence, provider initialization, webhook handling and expiry reconciliation foundations.

These are implementation claims based on repository contents, not a statement that the system has passed production acceptance testing. The project is not yet approved for production launch.

## Important data and security rules

- Public catalogue responses must include published products only.
- Supplier sourcing costs and supplier-private details must never be exposed through public APIs.
- Order totals must be calculated from database prices, never trusted from browser-submitted totals.
- Payment status must not become `PAID` from a browser redirect or an unverified provider message.
- Every payment success must be confirmed by the provider and checked against the exact order reference, amount and currency.
- Live payment processing remains disabled. Use sandbox/test credentials only.
- Keep database credentials, provider secrets and reconciliation secrets in environment variables or the deployment secret manager. Never commit real secrets.

## Catalogue API

The public catalogue endpoint is `GET /api/products`.

Optional query parameters:

- `q`: search product name, category and description.
- `category`: filter by a published category.

Examples:

```text
/api/products
/api/products?q=headphones
/api/products?category=Electronics
/api/products?q=wireless&category=Electronics
```

The database-backed catalogue is defined by the Prisma schema and product services. Do not use demo/sample values as real product offers.

## Local development

Requirements:

- Node.js 22
- PostgreSQL 16 or compatible PostgreSQL
- npm

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to a local development database.
3. Install dependencies and generate the Prisma client.
4. Apply migrations and start the development server.

```bash
npm install
npm run db:validate
npm run db:generate
npx prisma migrate deploy
npm run dev
```

Useful validation commands:

```bash
npm run typecheck
npm test
npm run lint
npm run build
```

Never point local development or tests at a production database.

## Admin access

Admin authentication and authorization are implemented in the application. Create the first administrator using the repository's `scripts/create-admin.mjs` utility and follow the current admin-access documentation in `docs/admin-access.md`. Do not commit administrator credentials.

## Payment integration — sandbox/test only

Payment initialization is server-side at `POST /api/payments/initialize`. The amount and currency are loaded from the saved order; client-supplied prices are not accepted.

Provider/currency pairing:

- SSLCommerz: BDT orders, hosted checkout, sandbox only.
- Stripe: USD orders, test-mode PaymentIntents only.

Configure only sandbox/test credentials using `.env.example`. The public origin and SSLCommerz IPN endpoint must use HTTPS in production.

Webhook endpoints:

- `POST /api/payments/webhooks/sslcommerz`
- `POST /api/payments/webhooks/stripe`

The implementation includes provider verification, event idempotency, payment-attempt expiry and reconciliation logic. These flows still require successful automated CI and end-to-end sandbox acceptance tests before being relied on operationally.

Payment reconciliation is exposed at `POST /api/payments/reconcile` and requires the configured `PAYMENT_RECONCILIATION_SECRET`. Keep that secret server-side and invoke the endpoint only from a trusted scheduler.

**Live payments are intentionally disabled.** Do not change provider credentials to live mode or accept real payments until provider account configuration, security review, production integration tests and operational monitoring are complete.

## Branch integration and CI

The repository integration review is recorded in `docs/repository-integration-review.md`.

The payment feature branch contains the storefront branch history plus the payment foundation and is the current superset integration candidate. Do not merge either draft pull request until GitHub Actions is confirmed to run and all required checks pass:

1. Prisma schema validation and migration deployment against fresh PostgreSQL.
2. TypeScript typecheck.
3. Automated unit and integration tests.
4. ESLint.
5. Production build.

A successful local command or an empty GitHub status response is not evidence of a passing CI run.
