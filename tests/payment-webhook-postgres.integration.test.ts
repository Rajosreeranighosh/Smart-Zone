import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CurrencyCode, OrderStatus, PaymentAttemptStatus, PaymentProvider, PaymentStatus } from "@prisma/client";

vi.mock("server-only", () => ({}));

import { prisma } from "@/app/lib/prisma";
import { POST as stripeWebhook } from "@/app/api/payments/webhooks/stripe/route";
import { handleSslCommerzIpn } from "@/app/lib/payment-webhooks";
import { reconcileExpiredPaymentAttempts } from "@/app/lib/payment-reconciliation";
import { POST as reconcileRoute } from "@/app/api/payments/reconcile/route";

const databaseAvailable = Boolean(process.env.DATABASE_URL);
const orderIds: string[] = [];
const attemptIds: string[] = [];
const oldWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const oldStripeKey = process.env.STRIPE_SECRET_KEY;
const oldSslStoreId = process.env.SSLCOMMERZ_STORE_ID;
const oldSslStorePassword = process.env.SSLCOMMERZ_STORE_PASSWORD;
const oldSslMode = process.env.SSLCOMMERZ_MODE;
const oldReconciliationSecret = process.env.PAYMENT_RECONCILIATION_SECRET;
const webhookSecret = "whsec_postgres_integration_test";

afterAll(async () => {
  if (attemptIds.length) await prisma.paymentAttempt.deleteMany({ where: { id: { in: attemptIds } } });
  if (orderIds.length) {
    await prisma.paymentEvent.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.auditLog.deleteMany({ where: { entityType: "order", entityId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  }
  if (oldStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = oldStripeKey;
  if (oldWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = oldWebhookSecret;
  if (oldSslStoreId === undefined) delete process.env.SSLCOMMERZ_STORE_ID;
  else process.env.SSLCOMMERZ_STORE_ID = oldSslStoreId;
  if (oldSslStorePassword === undefined) delete process.env.SSLCOMMERZ_STORE_PASSWORD;
  else process.env.SSLCOMMERZ_STORE_PASSWORD = oldSslStorePassword;
  if (oldSslMode === undefined) delete process.env.SSLCOMMERZ_MODE;
  else process.env.SSLCOMMERZ_MODE = oldSslMode;
  if (oldReconciliationSecret === undefined) delete process.env.PAYMENT_RECONCILIATION_SECRET;
  else process.env.PAYMENT_RECONCILIATION_SECRET = oldReconciliationSecret;
  await prisma.$disconnect();
});

function sign(body: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", webhookSecret).update(timestamp + "." + body).digest("hex");
  return "t=" + timestamp + ",v1=" + digest;
}

async function createPendingPayment(
  orderStatus: OrderStatus = OrderStatus.PENDING,
  currency: CurrencyCode = CurrencyCode.USD,
  provider: PaymentProvider = PaymentProvider.STRIPE,
) {
  const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
  const order = await prisma.order.create({
    data: {
      idempotencyKey: "payment-order-" + suffix,
      customerName: "Payment Integration",
      customerEmail: "payment-integration@example.test",
      customerPhone: "+8801700000000",
      currency,
      status: orderStatus,
      paymentStatus: PaymentStatus.PENDING,
      subtotalMinor: 2599n,
      shippingMinor: 0n,
      discountMinor: 0n,
      totalMinor: 2599n,
      shippingAddress1: "Payment Test Road",
      shippingCity: "Satkhira",
      shippingCountry: "Bangladesh",
    },
  });
  orderIds.push(order.id);
  const merchantReference = "SZ-" + suffix.replace(/[^a-z0-9]/gi, "").padEnd(32, "0").slice(0, 32);
  const attempt = await prisma.paymentAttempt.create({
    data: {
      orderId: order.id,
      provider,
      status: PaymentAttemptStatus.PENDING,
      amountMinor: order.totalMinor,
      currency,
      merchantReference,
      idempotencyKey: "payment-attempt-" + suffix,
      providerSessionId: provider === PaymentProvider.STRIPE ? "pi_test_" + suffix : "ssl_test_" + suffix,
    },
  });
  attemptIds.push(attempt.id);
  return { order, attempt };
}

function stripeEvent(input: {
  eventId: string;
  orderId: string;
  merchantReference: string;
  intentId: string;
  amountReceived?: number;
}) {
  return JSON.stringify({
    id: input.eventId,
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: input.intentId,
        status: "succeeded",
        amount_received: input.amountReceived ?? 2599,
        currency: "usd",
        metadata: { orderId: input.orderId, merchantReference: input.merchantReference },
      },
    },
  });
}

function webhookRequest(rawBody: string) {
  return new NextRequest("https://shop.example/api/payments/webhooks/stripe", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": sign(rawBody) },
    body: rawBody,
  });
}

describe.skipIf(!databaseAvailable)("Stripe payment webhook PostgreSQL integration", () => {
  it("confirms an exact payment once and acknowledges duplicate event delivery", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment();
    const raw = stripeEvent({
      eventId: "evt_payment_success_" + attempt.id,
      orderId: order.id,
      merchantReference: attempt.merchantReference,
      intentId: attempt.providerSessionId!,
    });

    const first = await stripeWebhook(webhookRequest(raw));
    expect(first.status).toBe(200);
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.PAID });
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id } }))
      .toMatchObject({ status: PaymentAttemptStatus.SUCCEEDED, providerTransactionId: attempt.providerSessionId });
    expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: order.id, action: "payment.succeeded" } })).toBe(1);

    const replay = await stripeWebhook(webhookRequest(raw));
    expect(replay.status).toBe(200);
    expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: order.id, action: "payment.succeeded" } })).toBe(1);
  });

  it("retries a concurrent Stripe webhook delivery after a transient database conflict", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment();
    const raw = stripeEvent({
      eventId: "evt_payment_concurrent_" + attempt.id,
      orderId: order.id,
      merchantReference: attempt.merchantReference,
      intentId: attempt.providerSessionId!,
    });

    const responses = await Promise.all([
      stripeWebhook(webhookRequest(raw)),
      stripeWebhook(webhookRequest(raw)),
    ]);
    expect(responses.every((response) => response.status === 200 || response.status === 503)).toBe(true);
    expect(responses.some((response) => response.status === 200)).toBe(true);

    for (let index = 0; index < responses.length; index++) {
      if (responses[index].status === 503) {
        const retry = await stripeWebhook(webhookRequest(raw));
        expect(retry.status).toBe(200);
      }
    }

    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.PAID });
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
      .toMatchObject({ status: PaymentAttemptStatus.SUCCEEDED });
    expect(await prisma.paymentEvent.count({
      where: { orderId: order.id, providerEventId: "evt_payment_concurrent_" + attempt.id },
    })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { entityType: "order", entityId: order.id, action: "payment.succeeded" },
    })).toBe(1);
  });

  it("rejects amount mismatches without changing the order or attempt", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment();
    const raw = stripeEvent({
      eventId: "evt_payment_amount_mismatch_" + attempt.id,
      orderId: order.id,
      merchantReference: attempt.merchantReference,
      intentId: attempt.providerSessionId!,
      amountReceived: 2598,
    });

    const response = await stripeWebhook(webhookRequest(raw));
    expect(response.status).toBe(409);
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.PENDING });
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
      .toMatchObject({ status: PaymentAttemptStatus.PENDING });
    expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
  });


  it("keeps a failed Stripe payment attempt retryable and accepts a later success", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment();
    const failed = JSON.stringify({
      id: "evt_payment_failed_" + attempt.id,
      type: "payment_intent.payment_failed",
      data: { object: {
        id: attempt.providerSessionId,
        status: "requires_payment_method",
        amount: 2599,
        currency: "usd",
        metadata: { orderId: order.id, merchantReference: attempt.merchantReference },
      } },
    });

    const response = await stripeWebhook(webhookRequest(failed));
    expect(response.status).toBe(200);
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.PENDING });
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
      .toMatchObject({ status: PaymentAttemptStatus.PENDING });
    expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { entityType: "order", entityId: order.id, action: "payment.failed_attempt" },
    })).toBe(1);

    const succeeded = stripeEvent({
      eventId: "evt_payment_success_after_failure_" + attempt.id,
      orderId: order.id,
      merchantReference: attempt.merchantReference,
      intentId: attempt.providerSessionId!,
    });
    const successResponse = await stripeWebhook(webhookRequest(succeeded));
    expect(successResponse.status).toBe(200);
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.PAID });
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
      .toMatchObject({ status: PaymentAttemptStatus.SUCCEEDED });
    expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(2);
    expect(await prisma.auditLog.count({
      where: { entityType: "order", entityId: order.id, action: "payment.succeeded" },
    })).toBe(1);
  });

  it("allows a fresh Stripe attempt only after the original PaymentIntent is canceled", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment();
    const raw = JSON.stringify({
      id: "evt_payment_canceled_" + attempt.id,
      type: "payment_intent.canceled",
      data: { object: {
        id: attempt.providerSessionId,
        status: "canceled",
        amount: 2599,
        currency: "usd",
        metadata: { orderId: order.id, merchantReference: attempt.merchantReference },
      } },
    });

    const response = await stripeWebhook(webhookRequest(raw));
    expect(response.status).toBe(200);
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
      .toMatchObject({ status: PaymentAttemptStatus.CANCELLED });
    const retry = await prisma.paymentAttempt.create({
      data: {
        orderId: order.id,
        provider: PaymentProvider.STRIPE,
        status: PaymentAttemptStatus.PENDING,
        amountMinor: order.totalMinor,
        currency: CurrencyCode.USD,
        merchantReference: attempt.merchantReference + "-retry",
        idempotencyKey: attempt.idempotencyKey + "-retry",
        providerSessionId: attempt.providerSessionId + "_retry",
      },
    });
    attemptIds.push(retry.id);
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(2);
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.FAILED });
  });

  it("reconciles SSLCommerz sandbox validation and safely ignores a repeated IPN", async () => {
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    const { order, attempt } = await createPendingPayment(
      OrderStatus.PENDING, CurrencyCode.BDT, PaymentProvider.SSLCOMMERZ,
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      status: "VALID",
      tran_id: attempt.merchantReference,
      bank_tran_id: "ssl-bank-" + attempt.id,
      amount: "25.99",
      currency: "BDT",
      risk_level: "0",
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    const body = new URLSearchParams({
      val_id: "ssl-validation-" + attempt.id,
      tran_id: attempt.merchantReference,
      status: "VALID",
    }).toString();
    const makeRequest = () => new NextRequest("https://shop.example/api/payments/webhooks/sslcommerz", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });

    try {
      const first = await handleSslCommerzIpn(makeRequest());
      expect(first.status).toBe(200);
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.PAID });
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);

      const replay = await handleSslCommerzIpn(makeRequest());
      expect(replay.status).toBe(200);
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("handles an expired Stripe checkout as a signed cancellation and permits retry", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment();
    const raw = JSON.stringify({
      id: "evt_payment_expired_" + attempt.id,
      type: "payment_intent.canceled",
      data: { object: {
        id: attempt.providerSessionId,
        status: "canceled",
        cancellation_reason: "abandoned",
        amount: 2599,
        currency: "usd",
        metadata: { orderId: order.id, merchantReference: attempt.merchantReference },
      } },
    });

    const response = await stripeWebhook(webhookRequest(raw));
    expect(response.status).toBe(200);
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
      .toMatchObject({ status: PaymentAttemptStatus.CANCELLED });
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.FAILED });

    const retry = await prisma.paymentAttempt.create({
      data: {
        orderId: order.id,
        provider: PaymentProvider.STRIPE,
        status: PaymentAttemptStatus.PENDING,
        amountMinor: order.totalMinor,
        currency: CurrencyCode.USD,
        merchantReference: attempt.merchantReference + "-after-expiry",
        idempotencyKey: attempt.idempotencyKey + "-after-expiry",
        providerSessionId: attempt.providerSessionId + "_after_expiry",
      },
    });
    attemptIds.push(retry.id);
    expect(await prisma.paymentAttempt.count({ where: { orderId: order.id } })).toBe(2);
  });

  it("reconciles an expired Stripe intent that already succeeded at the provider", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_reconciliation_integration";
    const { order, attempt } = await createPendingPayment();
    await prisma.paymentAttempt.update({
      where: { id: attempt.id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      id: attempt.providerSessionId,
      status: "succeeded",
      amount: 2599,
      amount_received: 2599,
      currency: "usd",
      metadata: { orderId: order.id, merchantReference: attempt.merchantReference },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.succeeded).toBe(1);
      expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
        .toMatchObject({ status: PaymentAttemptStatus.SUCCEEDED });
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.PAID });
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
      expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: order.id, action: "payment.succeeded.reconciled" } })).toBe(1);
      process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
      const lateWebhook = await stripeWebhook(webhookRequest(stripeEvent({
        eventId: "evt_after_reconcile_" + attempt.id,
        orderId: order.id,
        merchantReference: attempt.merchantReference,
        intentId: attempt.providerSessionId!,
      })));
      expect(lateWebhook.status).toBe(200);
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(2);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("does not reconcile a successful Stripe intent when the stored order total differs", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_reconciliation_integration";
    const { order, attempt } = await createPendingPayment();
    await prisma.order.update({ where: { id: order.id }, data: { totalMinor: 2600n } });
    await prisma.paymentAttempt.update({
      where: { id: attempt.id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      id: attempt.providerSessionId,
      status: "succeeded",
      amount: 2599,
      amount_received: 2599,
      currency: "usd",
      metadata: { orderId: order.id, merchantReference: attempt.merchantReference },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.succeeded).toBe(0);
      expect(result.failed).toBe(0);
      expect(result.skipped).toBe(1);
      expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
        .toMatchObject({ status: PaymentAttemptStatus.PENDING });
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true, totalMinor: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.PENDING, totalMinor: 2600n });
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
      expect(await prisma.auditLog.count({
        where: { entityType: "order", entityId: order.id, action: "payment.succeeded.reconciled" },
      })).toBe(0);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      await prisma.paymentAttempt.update({ where: { id: attempt.id }, data: { expiresAt: null } });
    }
  });

  it("cancels an expired Stripe intent only after Stripe confirms cancellation", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_reconciliation_integration";
    const { order, attempt } = await createPendingPayment();
    await prisma.paymentAttempt.update({
      where: { id: attempt.id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const intent = {
      id: attempt.providerSessionId,
      amount: 2599,
      currency: "usd",
      metadata: { orderId: order.id, merchantReference: attempt.merchantReference },
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const isCancel = String(input).endsWith("/cancel") && init?.method === "POST";
      return new Response(JSON.stringify({ ...intent, status: isCancel ? "canceled" : "requires_payment_method" }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    });
    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.cancelled).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
        .toMatchObject({ status: PaymentAttemptStatus.CANCELLED });
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.FAILED });
      process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
      const lateCancellation = JSON.stringify({
        id: "evt_after_reconcile_cancel_" + attempt.id,
        type: "payment_intent.canceled",
        data: { object: {
          id: attempt.providerSessionId, status: "canceled", amount: 2599, currency: "usd",
          metadata: { orderId: order.id, merchantReference: attempt.merchantReference },
        } },
      });
      expect((await stripeWebhook(webhookRequest(lateCancellation))).status).toBe(200);
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("recovers a missed SSLCommerz IPN through transaction query and validation", async () => {
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    const { order, attempt } = await createPendingPayment(
      OrderStatus.PENDING, CurrencyCode.BDT, PaymentProvider.SSLCOMMERZ,
    );
    await prisma.paymentAttempt.update({
      where: { id: attempt.id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const valId = "ssl-reconcile-val-" + attempt.id;
    const bankTranId = "ssl-reconcile-bank-" + attempt.id;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("merchantTransIDvalidationAPI.php")) {
        return new Response(JSON.stringify({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: [{
            status: "VALIDATED", tran_id: attempt.merchantReference, val_id: valId,
            amount: "25.99", currency: "BDT", bank_tran_id: bankTranId, risk_level: "0",
          }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("validationserverAPI.php")) {
        return new Response(JSON.stringify({
          status: "VALIDATED", tran_id: attempt.merchantReference, val_id: valId,
          amount: "25.99", currency: "BDT", bank_tran_id: bankTranId, risk_level: "0",
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error("Unexpected SSLCommerz endpoint");
    });
    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.succeeded).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id } }))
        .toMatchObject({ status: PaymentAttemptStatus.SUCCEEDED, providerTransactionId: bankTranId });
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.PAID });
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
      expect(await prisma.auditLog.count({
        where: { entityType: "order", entityId: order.id, action: "payment.succeeded.reconciled" },
      })).toBe(1);

      const lateIpn = new NextRequest("https://shop.example/api/payments/webhooks/sslcommerz", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ val_id: valId, tran_id: attempt.merchantReference }).toString(),
      });
      const replay = await handleSslCommerzIpn(lateIpn);
      expect(replay.status).toBe(200);
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("does not reconcile an SSLCommerz transaction with a mismatched amount", async () => {
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    const { order, attempt } = await createPendingPayment(
      OrderStatus.PENDING, CurrencyCode.BDT, PaymentProvider.SSLCOMMERZ,
    );
    await prisma.paymentAttempt.update({
      where: { id: attempt.id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      APIConnect: "DONE",
      no_of_trans_found: 1,
      element: [{
        status: "VALIDATED", tran_id: attempt.merchantReference, val_id: "ssl-bad-amount-" + attempt.id,
        amount: "26.00", currency: "BDT", bank_tran_id: "ssl-bad-bank-" + attempt.id, risk_level: "0",
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.failed).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
        .toMatchObject({ status: PaymentAttemptStatus.PENDING });
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.PENDING });
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    } finally {
      fetchSpy.mockRestore();
      // This deliberately unresolved attempt must not leak into the next
      // reconciliation test, which processes every expired pending attempt.
      await prisma.paymentAttempt.update({
        where: { id: attempt.id }, data: { expiresAt: null },
      });
    }
  });

  it("keeps SSLCommerz transactions pending when provider query says PENDING", async () => {
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    const { order, attempt } = await createPendingPayment(
      OrderStatus.PENDING, CurrencyCode.BDT, PaymentProvider.SSLCOMMERZ,
    );
    await prisma.paymentAttempt.update({
      where: { id: attempt.id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      APIConnect: "DONE",
      no_of_trans_found: 1,
      element: [{ status: "PENDING", tran_id: attempt.merchantReference }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.pending).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
        .toMatchObject({ status: PaymentAttemptStatus.PENDING });
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.PENDING });
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    } finally {
      fetchSpy.mockRestore();
      // This deliberately unresolved attempt must not be picked up by later
      // reconciliation tests, which process every expired pending attempt.
      await prisma.paymentAttempt.update({
        where: { id: attempt.id }, data: { expiresAt: null },
      });
    }
  });

  it("does not settle payments for cancelled orders", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment(OrderStatus.CANCELLED);
    const raw = stripeEvent({
      eventId: "evt_payment_cancelled_order_" + attempt.id,
      orderId: order.id,
      merchantReference: attempt.merchantReference,
      intentId: attempt.providerSessionId!,
    });

    const response = await stripeWebhook(webhookRequest(raw));
    expect(response.status).toBe(409);
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { status: true, paymentStatus: true } }))
      .toMatchObject({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PENDING });
    expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
  });
  it("keeps SSLCommerz store credentials out of reconciliation responses and application logs", async () => {
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    const storePassword = "sandbox-secret-do-not-log";
    process.env.SSLCOMMERZ_STORE_PASSWORD = storePassword;
    const reconciliationSecret = "reconciliation-test-secret-at-least-32-chars";
    process.env.PAYMENT_RECONCILIATION_SECRET = reconciliationSecret;
    const { attempt } = await createPendingPayment(
      OrderStatus.PENDING, CurrencyCode.BDT, PaymentProvider.SSLCOMMERZ,
    );
    await prisma.paymentAttempt.update({
      where: { id: attempt.id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      // Simulate a low-level network error whose message contains the full
      // request URL, as some HTTP clients and infrastructure layers do.
      throw new Error("Sandbox request failed: " + String(input));
    });
    const logSpies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    try {
      const response = await reconcileRoute(new NextRequest("https://shop.example/api/payments/reconcile", {
        method: "POST",
        headers: { authorization: "Bearer " + reconciliationSecret },
      }));
      expect(response.status).toBe(200);
      const responseText = await response.text();
      expect(responseText).not.toContain(storePassword);
      expect(responseText).not.toContain("store_passwd");
      // Reconciliation can issue more than one provider request while
      // recovering an expired transaction. Inspect every outbound request,
      // rather than assuming a single fetch.
      expect(fetchSpy).toHaveBeenCalled();
      for (const [input] of fetchSpy.mock.calls) {
        const requestedUrl = new URL(String(input));
        // The current provider REST contract requires this GET query parameter;
        // infrastructure log redaction remains a separate deployment control.
        expect(requestedUrl.searchParams.get("store_passwd")).toBe(storePassword);
      }
      for (const spy of logSpies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      fetchSpy.mockRestore();
      for (const spy of logSpies) spy.mockRestore();
      await prisma.paymentAttempt.update({
        where: { id: attempt.id }, data: { expiresAt: null },
      });
    }
  });

});
