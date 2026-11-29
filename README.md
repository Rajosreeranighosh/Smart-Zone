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
