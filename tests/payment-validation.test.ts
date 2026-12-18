import { describe, expect, it } from "vitest";
import { validateVerifiedPayment } from "@/app/lib/payment-validation";

const expected = {
  merchantReference: "order-ref-12345678",
  amountMinor: 12500n,
  currency: "BDT" as const,
};

const sslcommerz = {
  provider: "SSLCOMMERZ" as const,
  merchantReference: expected.merchantReference,
  transactionId: "bank-txn-001",
  status: "VALID",
  amountMinor: 12500n,
  currency: "BDT",
};

describe("verified payment acceptance policy", () => {
  it("accepts an exact successful provider-verified payment", () => {
    expect(validateVerifiedPayment(expected, sslcommerz)).toEqual({ valid: true });
  });

  it("rejects a mismatched amount", () => {
    expect(validateVerifiedPayment(expected, { ...sslcommerz, amountMinor: 12499n }))
      .toEqual({ valid: false, reason: "amount_mismatch" });
  });

  it("rejects a mismatched currency", () => {
    expect(validateVerifiedPayment(expected, { ...sslcommerz, currency: "USD" }))
      .toEqual({ valid: false, reason: "currency_mismatch" });
  });

  it("rejects a mismatched merchant reference", () => {
    expect(validateVerifiedPayment(expected, { ...sslcommerz, merchantReference: "other-order" }))
      .toEqual({ valid: false, reason: "merchant_reference_mismatch" });
  });

  it("rejects provider states other than an explicit success", () => {
    expect(validateVerifiedPayment(expected, { ...sslcommerz, status: "FAILED" }))
      .toEqual({ valid: false, reason: "provider_payment_not_successful" });
    expect(validateVerifiedPayment(expected, {
      ...sslcommerz, provider: "STRIPE", status: "processing",
    })).toEqual({ valid: false, reason: "provider_payment_not_successful" });
  });

  it("accepts Stripe only when the provider reports succeeded", () => {
    expect(validateVerifiedPayment({ ...expected, currency: "USD" }, {
      provider: "STRIPE",
      merchantReference: expected.merchantReference,
      transactionId: "pi_123",
      status: "succeeded",
      amountMinor: 12500n,
      currency: "usd",
    })).toEqual({ valid: true });
  });

  it("rejects a missing provider transaction ID", () => {
    expect(validateVerifiedPayment(expected, { ...sslcommerz, transactionId: " " }))
      .toEqual({ valid: false, reason: "missing_transaction_id" });
  });
});
