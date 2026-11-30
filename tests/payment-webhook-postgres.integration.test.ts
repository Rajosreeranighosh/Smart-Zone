import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CurrencyCode, OrderStatus, PaymentAttemptStatus, PaymentProvider, PaymentStatus } from "@prisma/client";

vi.mock("server-only", () => ({}));

import { prisma } from "@/app/lib/prisma";
import { POST as stripeWebhook } from "@/app/api/payments/webhooks/stripe/route";

const databaseAvailable = Boolean(process.env.DATABASE_URL);
const orderIds: string[] = [];
const attemptIds: string[] = [];
const oldWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const webhookSecret = "whsec_postgres_integration_test";

afterAll(async () => {
  if (attemptIds.length) await prisma.paymentAttempt.deleteMany({ where: { id: { in: attemptIds } } });
  if (orderIds.length) {
    await prisma.paymentEvent.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.auditLog.deleteMany({ where: { entityType: "order", entityId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  }
  if (oldWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = oldWebhookSecret;
  await prisma.$disconnect();
});

function sign(body: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", webhookSecret).update(timestamp + "." + body).digest("hex");
  return "t=" + timestamp + ",v1=" + digest;
}

async function createPendingPayment(orderStatus: OrderStatus = OrderStatus.PENDING) {
  const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
  const order = await prisma.order.create({
    data: {
      idempotencyKey: "payment-order-" + suffix,
      customerName: "Payment Integration",
      customerEmail: "payment-integration@example.test",
      customerPhone: "+8801700000000",
      currency: CurrencyCode.USD,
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
      provider: PaymentProvider.STRIPE,
      status: PaymentAttemptStatus.PENDING,
      amountMinor: order.totalMinor,
      currency: CurrencyCode.USD,
      merchantReference,
      idempotencyKey: "payment-attempt-" + suffix,
      providerSessionId: "pi_test_" + suffix,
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


  it("records signed Stripe payment failures and permits a fresh attempt", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const { order, attempt } = await createPendingPayment();
    const raw = JSON.stringify({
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

    const response = await stripeWebhook(webhookRequest(raw));
    expect(response.status).toBe(200);
    expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
      .toMatchObject({ paymentStatus: PaymentStatus.FAILED });
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } }))
      .toMatchObject({ status: PaymentAttemptStatus.FAILED });
    expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: order.id, action: "payment.failed" } })).toBe(1);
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
});
