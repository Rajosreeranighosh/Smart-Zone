# Payment release acceptance checklist

**Current release decision: NO-GO for live payments.**

This checklist is the evidence gate for moving payment processing beyond sandbox. A green CI run is necessary, but it does not prove provider behavior or deployment infrastructure configuration.

## 1. Code and automated validation

- [ ] Review the complete payment diff in PR #2, including migrations, webhook routes, reconciliation, checkout initialization, and audit logging.
- [ ] Confirm latest CI is green on the exact PR head SHA.
- [ ] Confirm fresh PostgreSQL migration and rollback/restore procedures have been exercised against a disposable database.
- [ ] Confirm duplicate webhook delivery produces exactly one payment event and one order settlement.
- [ ] Confirm a provider amount, currency, merchant-reference, order-total, or order-state mismatch never marks an order PAID.
- [ ] Confirm browser success/failure/cancel redirects cannot change payment status.
- [ ] Confirm failed Stripe confirmation remains retryable when the PaymentIntent is still active; only provider-confirmed cancellation permits a new attempt.
- [ ] Confirm unknown or inconclusive SSLCommerz query states remain pending.
- [ ] Confirm supplier costs and credentials are absent from public APIs, customer responses, audit metadata, and browser bundles.

## 2. SSLCommerz sandbox contract tests

Use sandbox credentials only. Record the test date, environment, application commit SHA, provider merchant reference, expected result, and redacted evidence. Never attach credentials, full request URLs, or customer personal data.

- [ ] Successful checkout: provider session is created and the customer is redirected to an HTTPS SSLCommerz gateway.
- [ ] Valid transaction: transaction-query lookup and validation lookup agree on transaction ID, validation ID, amount, and BDT currency; exactly one payment event is recorded and the order becomes PAID.
- [ ] Invalid signature/callback: no payment state change.
- [ ] Duplicate IPN/callback: no duplicate settlement or audit event.
- [ ] Delayed callback after reconciliation: no second settlement.
- [ ] Explicit provider query status FAILED: expired reservation is released only when every matching result is documented FAILED.
- [ ] No matching transaction record: attempt remains pending for investigation; it is not marked failed or paid.
- [ ] Unknown query status (including undocumented CANCELLED/INVALID/EXPIRED values): attempt remains pending.
- [ ] Ambiguous initialization timeout after request transmission: local attempt remains pending; retry does not create a second provider session.
- [ ] Amount/currency/merchant-reference mismatch and risk flag: order remains unpaid.
- [ ] Provider outage or malformed response: no order settlement; generic error only.

If SSLCommerz cannot confirm whether a timed-out initialization created a remote session, do not retry automatically or release the reservation based only on absence of a query result. Obtain provider-side confirmation/manual reconciliation.

## 3. SSLCommerz credential and infrastructure logging verification

The v4 transaction-query REST contract currently places `store_passwd` in a GET query string. Application-level tests do not prove that infrastructure avoids recording it.

Before production credentials are used:

- [ ] Obtain written confirmation from SSLCommerz if a currently supported v4 POST/SOAP alternative exists; validate the exact contract in sandbox before implementation. Do not infer v4 support from older documentation.
- [ ] Use a deliberately fake, unique canary value in staging (never a real merchant password).
- [ ] Exercise reconciliation through the complete production-equivalent path.
- [ ] Inspect reverse-proxy and load-balancer access logs.
- [ ] Inspect hosting/platform request logs and function traces.
- [ ] Inspect APM spans, error traces, outbound HTTP diagnostics, and support/debug exports.
- [ ] Verify the canary value and the `store_passwd` parameter value are absent. Prefer suppressing full outbound request targets or allowlisting safe query parameters.
- [ ] Retain redacted evidence, reviewer, timestamp, and configuration version.
- [ ] Rotate any credential that appears in any log or trace.

A checkbox is not complete based on configuration screenshots alone: capture and inspect actual staging log output.

## 4. Stripe sandbox contract tests

- [ ] Successful PaymentIntent: signed `payment_intent.succeeded` with exact amount/currency/metadata settles once.
- [ ] Retryable failure: `payment_intent.payment_failed` leaves the attempt/order pending; a later success on the same intent settles once.
- [ ] Cancellation: only provider-confirmed `payment_intent.canceled` ends the attempt and allows a new attempt.
- [ ] Duplicate and concurrent webhook deliveries: exactly one PaymentEvent and one settlement audit entry.
- [ ] Invalid webhook signature, wrong metadata, wrong amount, wrong currency, stale order total, and cancelled order: no settlement.
- [ ] Provider API timeout, rate limit, and transient database serialization conflict: retryable response/behavior without duplicate settlement.
- [ ] Expired intent in a non-terminal or unknown state: it remains pending unless provider cancellation is confirmed.

## 5. Production operations and rollback readiness

- [ ] Store provider secrets in the deployment secret manager; no secrets in Git, build artifacts, browser-visible variables, or support tickets.
- [ ] Verify HTTPS, webhook endpoint reachability, provider allowlists (if applicable), and correct production callback URLs.
- [ ] Configure a high-entropy reconciliation secret (at least 32 characters) and restrict who can invoke the endpoint.
- [ ] Configure bounded reconciliation scheduling, alerting for repeated failures/pending attempts, and an operator-owned manual review process.
- [ ] Document credential rotation, provider outage response, refund handling, and database restore procedures.
- [ ] Confirm monitoring and audit events do not contain credentials, full URLs, payment tokens, or unnecessary customer data.
- [ ] Complete an independent security review and obtain explicit release approval from the repository owner.

## 6. Release decision

All sections above require evidence. Any unresolved mismatch, duplicate settlement, ambiguous provider state, or credential exposure is an automatic **NO-GO**.

Until every required item is completed and approved:
- Keep SSLCommerz in sandbox mode.
- Keep Stripe test keys only.
- Keep live payment processing disabled.
- Keep PR #2 draft and unmerged.
- Do not mark an order PAID except through verified provider settlement.

## Evidence record

For each test, record:

| Field | Value |
|---|---|
| Test / control | |
| Date and environment | |
| Application commit SHA | |
| Expected result | |
| Actual result | |
| Evidence location (redacted) | |
| Tester / reviewer | |
| Pass / fail / blocked | |
