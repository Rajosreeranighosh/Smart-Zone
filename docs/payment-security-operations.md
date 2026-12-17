# Payment security operations

This document records the deployment controls required before any real payment credentials or live provider mode may be enabled.

## SSLCommerz reconciliation credential handling

The reconciliation implementation currently uses SSLCommerz's documented REST transaction-query API. The v4 developer documentation specifies HTTP GET for the transaction-query endpoints and lists `store_passwd` as a required request parameter:

- https://developer.sslcommerz.com/doc/v4/

That REST contract places the credential in the query string. Query strings can be recorded by reverse proxies, hosting access logs, APM agents, outbound HTTP diagnostics, and support traces even when application code does not log them.

The older v3.5 documentation describes SOAP POST alternatives for validation and transaction-query methods. The current v4 documentation reviewed for this project does not document the SOAP alternative. Do not switch to a guessed SOAP envelope or assume the older contract is supported by the v4 integration. Obtain current provider confirmation and validate the exact WSDL/operation against sandbox before changing the transport.

### Required deployment controls

Before any live SSLCommerz credentials are introduced:

1. Configure every proxy, load balancer, hosting platform, APM tool, and outbound HTTP diagnostic system to redact the `store_passwd` query parameter. Prefer logging only the path and an allowlisted set of non-secret query parameters.
2. Disable verbose request-target logging for the SSLCommerz reconciliation outbound request wherever full redaction cannot be guaranteed.
3. Do not log full request URLs, request options, environment variables, or provider credentials in application code or exception reports.
4. Keep reconciliation errors generic. Do not return provider response bodies or request URLs to customers or administrators.
5. Restrict sandbox and live store credentials to server-side secrets. Never place them in browser bundles, public environment variables, audit metadata, or Git.
6. Rotate the store password promptly if it appears in any proxy, APM, CI, support, or application log.
7. Verify these controls with a deliberately fake credential in a staging log-capture test before onboarding production credentials.

The current application catches reconciliation-provider errors and returns generic failure counts; the reconciliation route also returns a generic 503 response. These application-level safeguards do not replace infrastructure log redaction.

## Payment mode safety

- Live payment processing remains disabled.
- Keep `SSLCOMMERZ_MODE` set to sandbox and use test-only Stripe credentials.
- Never mark an order paid based on a browser redirect or unverified callback.
- Only provider-verified transaction status, amount, currency, merchant reference, and order state may settle an order.
- Keep payment webhook and reconciliation secrets server-side.

## Review status

The PostgreSQL concurrency migration and integration tests are in place. The lockfile is committed on `feature/payment-foundation`. The SSLCommerz URL-credential risk remains a deployment/security acceptance item until the exact provider transport and all infrastructure log-redaction controls have been verified. Do not enable live payments or merge this draft PR on the basis of CI success alone.
