import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyStripeWebhookSignature } from "@/app/lib/payment-signature";

const secret = "whsec_test_secret";
const now = 1_800_000_000;

function signed(body: string, timestamp = now) {
  const digest = createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
  return "t=" + timestamp + ",v1=" + digest;
}

describe("Stripe webhook signature verification", () => {
  it("accepts a correctly signed raw body", () => {
    const body = '{"id":"evt_123","type":"payment_intent.succeeded"}';
    expect(verifyStripeWebhookSignature(body, signed(body), secret, now)).toBe(true);
  });

  it("rejects a modified body", () => {
    const body = '{"id":"evt_123","type":"payment_intent.succeeded"}';
    expect(verifyStripeWebhookSignature(body + " ", signed(body), secret, now)).toBe(false);
  });

  it("rejects invalid signatures", () => {
    expect(verifyStripeWebhookSignature("{}", "t=" + now + ",v1=" + "a".repeat(64), secret, now)).toBe(false);
  });

  it("rejects stale timestamps", () => {
    const body = "{}";
    expect(verifyStripeWebhookSignature(body, signed(body, now - 301), secret, now)).toBe(false);
  });

  it("accepts any valid v1 signature when multiple signatures are present", () => {
    const body = "{}";
    expect(verifyStripeWebhookSignature(body, "t=" + now + ",v1=" + "b".repeat(64) + "," + signed(body), secret, now)).toBe(true);
  });
});
