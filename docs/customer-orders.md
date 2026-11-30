# Customer orders foundation

This milestone introduces durable order records without enabling payment capture or shipping-provider calls.

## Data model

- `Order` stores customer contact details and a shipping-address snapshot. The snapshot remains stable if a customer later changes their address.
- `OrderItem` stores product name, slug, SKU, quantity and price snapshots so historical orders do not change when catalogue details or prices change.
- Monetary values use integer minor units (poisha for BDT and cents for USD) and PostgreSQL `BIGINT`.
- `idempotencyKey` is unique so the checkout API can safely retry a submission without creating duplicate orders.
- Order fulfillment and payment states are separate. A cancelled order is not automatically treated as a refunded payment.

## Safety boundaries

- Public checkout must accept product IDs and quantities only; prices and totals must always be loaded and calculated on the server.
- The next API milestone must validate published products and currency-specific prices in a database transaction.
- Inventory reservation must use an atomic conditional update and must respect each product's inventory policy. Do not trust client-supplied stock values.
- Payment status must remain `UNPAID` until a verified payment-provider webhook confirms payment. Never mark an order paid from a browser redirect.
- Do not collect or store card numbers, CVVs, passwords, or payment credentials.
- Customer order lookup must require a high-entropy order access token or authenticated customer session; email address alone is not authorization.

## Current scope

The schema and migration are the first checkout step only. No public order-creation endpoint, stock reservation, payment processing, shipping integration, customer login, or order-tracking page is enabled yet.
