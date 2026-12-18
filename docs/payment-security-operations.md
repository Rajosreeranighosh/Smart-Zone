# Payment security operations

This document records the deployment controls required before any real payment credentials or live provider mode may be enabled.

## SSLCommerz reconciliation credential handling

The current reconciliation implementation uses SSLCommerz's REST transaction-query API. The official v4 reference documents HTTP GET for the REST transaction-query endpoint and requires `store_passwd` as a request parameter:

- https://developer.sslcommerz.com/doc/v4/

The older general Developers documentation (labelled **Documentation v3.5**, last updated September 22, 2017) lists SOAP POST alternatives for transaction query, including `checkMerchantTransId(...)` and `checkSsessionKey(...)`, with a WSDL endpoint pattern at `/validator/api/merchantTransIDvalidationAPI.php?wsdl`:

- https://developer.sslcommerz.com/docs.html

However, this is legacy v3.5 documentation, not evidence that SOAP transaction-query is supported by the current v4 integration. The current v4 reference documents the REST transaction-query endpoint as GET with `store_passwd` as a request parameter and does not document a SOAP transaction-query contract:

- https://developer.sslcommerz.com/doc/v4/

Treat SOAP only as an unverified question for SSLCommerz support—not as an approved or currently documented v4 alternative. Do not implement a guessed SOAP envelope or switch transport based on the legacy method listing.

### Required provider/sandbox verification

Before adopting SOAP:

1. Obtain confirmation from SSLCommerz support that the listed SOAP transaction-query operation is supported for the merchant's current v4 integration and sandbox account.
2. Obtain or retrieve the exact WSDL and verify the operation name, namespace, argument order/types, endpoint, TLS requirements, and response schema.
3. Make a sandbox-only request using a disposable test credential and a known test transaction.
4. Confirm the password is sent only in the SOAP body and does not appear in the URL, redirects, exception text, or captured diagnostics.
5. Validate returned transaction ID, validation ID, amount, currency, and status against the existing reconciliation acceptance rules.
6. Add automated contract/regression tests with mocked SOAP responses and a sandbox evidence record before changing the production code path.
7. Keep the existing REST query path disabled for any environment where query-string logging cannot be ruled out, unless infrastructure redaction has been verified end-to-end.

### Infrastructure log controls

Even after a SOAP transport is adopted, verify that no credentials or sensitive request bodies are retained by:

1. Reverse proxies and load balancers.
2. Hosting/platform request logs and function traces.
3. APM spans, error traces, outbound HTTP diagnostics, and support/debug exports.
4. CI logs and application exception reports.

Use a deliberately fake, unique canary value in staging (never a real merchant password). Exercise reconciliation through the complete production-equivalent path and inspect actual captured logs. Verify the canary is absent. Prefer suppressing full outbound request targets and request bodies rather than relying on ad-hoc redaction. Rotate any credential that appears in any log or trace.

The application catches reconciliation-provider errors and returns generic failure counts; the reconciliation route also returns a generic 503 response. These application-level safeguards do not replace infrastructure log redaction.

## Payment mode safety

- Live payment processing remains disabled.
- Keep `SSLCOMMERZ_MODE` set to sandbox and use test-only Stripe credentials.
- Never mark an order paid based on a browser redirect or unverified callback.
- Only provider-verified transaction status, amount, currency, merchant reference, and order state may settle an order.
- Keep payment webhook and reconciliation secrets server-side.

## Review status

The PostgreSQL concurrency migration and integration tests are in place. The lockfile is committed on `feature/payment-foundation`. The SSLCommerz query-string credential risk remains an open acceptance item until either (a) the documented SOAP operation is confirmed and sandbox-tested for the current v4 merchant integration, or (b) end-to-end infrastructure redaction is verified using a fake canary. Do not enable live payments or merge this draft PR on the basis of CI success alone.
