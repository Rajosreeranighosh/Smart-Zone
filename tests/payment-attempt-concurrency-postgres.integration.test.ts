import { afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CurrencyCode, PaymentAttemptStatus, PaymentProvider, PaymentStatus } from "@prisma/client";

vi.mock("server-only", () => ({}));
vi.mock("@/app/lib/payment-providers", () => ({
  createProviderSession: vi.fn(async ({ idempotencyKey }: { idempotencyKey: string }) => ({
    providerSessionId: `pi_test_${idempotencyKey}`,
    redirectUrl: "",
    clientSecret: `secret_${idempotencyKey}`,
  })),
}));

import { prisma } from "@/app/lib/prisma";
import { POST as initializePayment } from "@/app/api/payments/initialize/route";
import { createProviderSession } from "@/app/lib/payment-providers";

const databaseAvailable = Boolean(process.env.DATABASE_URL);
const orderIds: string[] = [];
const attemptIds: string[] = [];

afterAll(async () => {
  if (attemptIds.length) {
    await prisma.paymentAttempt.deleteMany({ where: { id: { in: attemptIds } } });
  }
  if (orderIds.length) {
    await prisma.auditLog.deleteMany({
      where: { entityType: "payment_attempt", entityId: { in: attemptIds } },
    });
    await prisma.paymentEvent.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  }
  await prisma.$disconnect();
});

async function createUnpaidOrder(currency: CurrencyCode = CurrencyCode.USD) {
  const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
  const order = await prisma.order.create({
    data: {
      idempotencyKey: "payment-concurrency-order-" + suffix,
      customerName: "Concurrency Test",
      customerEmail: "concurrency@example.test",
      customerPhone: "+8801700000000",
      currency,
      paymentStatus: PaymentStatus.UNPAID,
      subtotalMinor: 2599n,
      shippingMinor: 0n,
      discountMinor: 0n,
      totalMinor: 2599n,
      shippingAddress1: "Concurrency Test Road",
      shippingCity: "Khulna",
      shippingCountry: "Bangladesh",
    },
  });
  orderIds.push(order.id);
  return order;
}

function request(orderId: string, idempotencyKey: string, provider: "STRIPE" | "SSLCOMMERZ" = "STRIPE") {
  return new NextRequest("https://shop.example/api/payments/initialize", {
    method: "POST",
    headers: {
      origin: "https://shop.example",
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({
      orderId,
      provider,
      customerEmail: "concurrency@example.test",
    }),
  });
}

describe.skipIf(!databaseAvailable)("Payment-attempt concurrency PostgreSQL integration", () => {
  it("allows only one active attempt and one provider session for concurrent distinct checkout keys", async () => {
    vi.mocked(createProviderSession).mockClear();
    const order = await createUnpaidOrder();

    const responses = await Promise.all([
      initializePayment(request(order.id, "concurrency-key-alpha")),
      initializePayment(request(order.id, "concurrency-key-bravo")),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(vi.mocked(createProviderSession)).toHaveBeenCalledTimes(1);

    const attempts = await prisma.paymentAttempt.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: "asc" },
    });
    attemptIds.push(...attempts.map((attempt) => attempt.id));
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe(PaymentAttemptStatus.PENDING);
    expect(attempts[0].providerSessionId).toBeTruthy();
  });

  it("does not create a second SSLCommerz session after an ambiguous provider timeout", async () => {
    vi.mocked(createProviderSession).mockClear();
    vi.mocked(createProviderSession).mockRejectedValueOnce(new Error("provider request timed out"));
    const order = await createUnpaidOrder(CurrencyCode.BDT);
    const key = "sslcommerz-timeout-recovery-key";

    const first = await initializePayment(request(order.id, key, "SSLCOMMERZ"));
    expect(first.status).toBe(503);

    const attempt = await prisma.paymentAttempt.findUnique({ where: { idempotencyKey: key } });
    expect(attempt).not.toBeNull();
    if (!attempt) throw new Error("Expected the payment reservation to exist");
    attemptIds.push(attempt.id);
    expect(attempt.status).toBe(PaymentAttemptStatus.PENDING);
    expect(attempt.providerSessionId).toBeNull();
    expect(attempt.expiresAt).not.toBeNull();
    expect(attempt.expiresAt!.getTime()).toBeGreaterThan(Date.now());

    const retry = await initializePayment(request(order.id, key, "SSLCOMMERZ"));
    expect(retry.status).toBe(409);
    expect(vi.mocked(createProviderSession)).toHaveBeenCalledTimes(1);
  });

  it("enforces the active-attempt invariant at the database level under concurrent inserts", async () => {
    const order = await createUnpaidOrder();
    const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
    const create = (key: string) => prisma.paymentAttempt.create({
      data: {
        orderId: order.id,
        provider: PaymentProvider.STRIPE,
        status: PaymentAttemptStatus.CREATED,
        amountMinor: order.totalMinor,
        currency: order.currency,
        merchantReference: "SZ-" + suffix + "-" + key,
        idempotencyKey: "db-concurrency-" + suffix + "-" + key,
      },
    });

    const results = await Promise.allSettled([create("one"), create("two")]);
    const created = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const attempts = await prisma.paymentAttempt.findMany({ where: { orderId: order.id } });
    attemptIds.push(...attempts.map((attempt) => attempt.id));
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe(PaymentAttemptStatus.CREATED);
  });
});
