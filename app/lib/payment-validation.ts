export type PaymentProvider = "SSLCOMMERZ" | "STRIPE";

export type ExpectedPayment = {
  merchantReference: string;
  amountMinor: bigint;
  currency: "BDT" | "USD";
};

export type VerifiedProviderPayment = {
  provider: PaymentProvider;
  merchantReference: string;
  transactionId: string;
  status: string;
  amountMinor: bigint;
  currency: string;
};

/**
 * Applies the common acceptance policy after a provider adapter has
 * authenticated the notification and independently verified it with the
 * provider API. This function does not authenticate webhook requests.
 */
export function validateVerifiedPayment(
  expected: ExpectedPayment,
  received: VerifiedProviderPayment,
): { valid: true } | { valid: false; reason: string } {
  if (!received.transactionId.trim()) return { valid: false, reason: "missing_transaction_id" };
  if (received.merchantReference !== expected.merchantReference) {
    return { valid: false, reason: "merchant_reference_mismatch" };
  }
  if (received.amountMinor !== expected.amountMinor || received.amountMinor <= 0n) {
    return { valid: false, reason: "amount_mismatch" };
  }
  if (received.currency.toUpperCase() !== expected.currency) {
    return { valid: false, reason: "currency_mismatch" };
  }

  const successful = received.provider === "SSLCOMMERZ"
    ? received.status === "VALID"
    : received.status === "succeeded";
  if (!successful) return { valid: false, reason: "provider_payment_not_successful" };

  return { valid: true };
}
