# SMART ZONE

A multi-category e-commerce and dropshipping platform serving Bangladesh and international customers.

## Product direction

- English-only storefront
- Multi-category product catalogue
- Bangladesh and international markets
- Responsive, mobile-first shopping experience
- Shopping cart and product discovery
- Extensible checkout, payments, shipping, supplier and order-management modules

## Technology

- Next.js App Router
- React
- TypeScript
- CSS (responsive design)

## Catalogue API

The initial read-only catalogue endpoint is available at `GET /api/products`.

Optional query parameters:

- `q`: case-insensitive search across product name, category and description (maximum 100 characters).
- `category`: one of the published catalogue categories; defaults to `All`.

Examples:

```text
/api/products
/api/products?q=headphones
/api/products?category=Electronics
/api/products?q=wireless&category=Electronics
```

The endpoint currently reads the demo catalogue in `app/lib/products.ts`. It is deliberately read-only: product administration, persistent storage, stock management and supplier data are not implemented yet. Do not treat the sample products or prices as live offers.

## Development

The initial storefront foundation is being built on the `feature/storefront-foundation` branch. Backend services, authentication, persistent catalog data, payments, shipping integrations and production deployment will be added in later milestones.

## Local setup

```bash
npm install
npm run dev
```

## Payment integration (sandbox only)

Payment initialization is server-side at `POST /api/payments/initialize`.
The request requires an `Idempotency-Key` header and a JSON body containing
`orderId`, `provider` (`SSLCOMMERZ` or `STRIPE`) and the order customer's
`customerEmail`. The amount and currency always come from the saved order;
client-supplied prices are never accepted.

Provider/currency pairing is enforced:
- SSLCommerz: BDT orders, hosted checkout.
- Stripe: USD orders, PaymentIntent client secret.

Configure the environment variables in `.env.example` using sandbox/test
credentials stored in your deployment secret manager. Never commit real keys.
The public origin and SSLCommerz IPN endpoint must use HTTPS in production.

Webhook endpoints:
- `POST /api/payments/webhooks/sslcommerz`: verifies the transaction with the
  SSLCommerz sandbox validation API before accepting it.
- `POST /api/payments/webhooks/stripe`: verifies the raw request body against
  the Stripe signature, enforces a five-minute timestamp tolerance, and handles
  succeeded, failed and cancelled PaymentIntents with exact order/amount checks.

A verified success updates the payment attempt, order payment status, unique
provider event record and audit log in one database transaction. Duplicate
provider events are acknowledged without applying the payment twice. Cancelled
orders and amount, currency, merchant-reference or transaction mismatches are
rejected. Browser return URLs never mark an order as paid.

## Payment expiry and reconciliation

New payment attempts receive a 30-minute expiry timestamp. A scheduler can call
`POST /api/payments/reconcile` every five minutes using the
`Authorization: Bearer <PAYMENT_RECONCILIATION_SECRET>` header. Keep the
reconciliation secret in the deployment secret manager; never expose it to the
browser or commit it.

For expired Stripe test-mode intents, reconciliation retrieves the intent
directly from Stripe. A provider-confirmed success is recorded atomically as
paid. A cancellable intent is cancelled at Stripe first and is only marked
cancelled locally after Stripe confirms the cancelled state. Processing,
unknown, and mismatched provider states remain unresolved for a later retry.

For expired SSLCommerz sandbox attempts, reconciliation queries the merchant
transaction ID, then validates a single successful result using the separate
SSLCommerz validation API. It checks the merchant reference, validation ID,
bank transaction ID, exact BDT amount, currency and risk level before the
atomic payment update. Its provider event ID is shared with IPN processing so
a delayed IPN cannot apply the same payment twice. Ambiguous, mismatched,
failed, and still-pending provider results are not marked paid; they remain
available for a later check or manual review. Live SSLCommerz reconciliation
is disabled.

The endpoint processes at most 25 expired attempts per provider per call.

**Live payments are intentionally disabled.** Do not switch provider credentials
to live mode or accept real payments until live-mode validation, provider
account configuration, and production integration tests have been completed.
