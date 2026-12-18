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
import { handleSslCommerzIpn } from "@/app/lib/payment-webhooks";
import { createProviderSession } from "@/app/lib/payment-providers";
import { reconcileExpiredPaymentAttempts } from "@/app/lib/payment-reconciliation";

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
    await prisma.auditLog.deleteMany({
      where: { entityType: "order", entityId: { in: orderIds } },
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

  it("releases an expired SSLCommerz attempt only after the provider confirms a terminal failure", async () => {
    const order = await createUnpaidOrder(CurrencyCode.BDT);
    await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: PaymentStatus.PENDING } });
    const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
    const attempt = await prisma.paymentAttempt.create({
      data: {
        orderId: order.id, provider: PaymentProvider.SSLCOMMERZ,
        status: PaymentAttemptStatus.PENDING, amountMinor: order.totalMinor,
        currency: CurrencyCode.BDT, merchantReference: "SZ-SSL-FAIL-" + suffix,
        idempotencyKey: "ssl-terminal-failure-" + suffix,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    attemptIds.push(attempt.id);

    const originalFetch = global.fetch;
    const originalEnv = {
      mode: process.env.SSLCOMMERZ_MODE,
      storeId: process.env.SSLCOMMERZ_STORE_ID,
      password: process.env.SSLCOMMERZ_STORE_PASSWORD,
    };
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    global.fetch = vi.fn(async () => new Response(JSON.stringify({
      APIConnect: "DONE",
      element: [{ tran_id: attempt.merchantReference, status: "FAILED" }],
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.cancelled).toBe(1);
      const savedAttempt = await prisma.paymentAttempt.findUnique({ where: { id: attempt.id } });
      const savedOrder = await prisma.order.findUnique({ where: { id: order.id } });
      expect(savedAttempt?.status).toBe(PaymentAttemptStatus.CANCELLED);
      expect(savedOrder?.paymentStatus).toBe(PaymentStatus.FAILED);
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
      expect(await prisma.auditLog.count({ where: { entityId: order.id, action: "payment.terminal_failure.reconciled" } })).toBe(1);
    } finally {
      global.fetch = originalFetch;
      if (originalEnv.mode === undefined) delete process.env.SSLCOMMERZ_MODE; else process.env.SSLCOMMERZ_MODE = originalEnv.mode;
      if (originalEnv.storeId === undefined) delete process.env.SSLCOMMERZ_STORE_ID; else process.env.SSLCOMMERZ_STORE_ID = originalEnv.storeId;
      if (originalEnv.password === undefined) delete process.env.SSLCOMMERZ_STORE_PASSWORD; else process.env.SSLCOMMERZ_STORE_PASSWORD = originalEnv.password;
    }
  });

  it("keeps an expired SSLCommerz reservation pending when the provider has no matching record", async () => {
    const order = await createUnpaidOrder(CurrencyCode.BDT);
    const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
    const attempt = await prisma.paymentAttempt.create({
      data: {
        orderId: order.id, provider: PaymentProvider.SSLCOMMERZ,
        status: PaymentAttemptStatus.PENDING, amountMinor: order.totalMinor,
        currency: CurrencyCode.BDT, merchantReference: "SZ-SSL-MISSING-" + suffix,
        idempotencyKey: "ssl-no-record-" + suffix,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    attemptIds.push(attempt.id);

    const originalFetch = global.fetch;
    const originalEnv = {
      mode: process.env.SSLCOMMERZ_MODE,
      storeId: process.env.SSLCOMMERZ_STORE_ID,
      password: process.env.SSLCOMMERZ_STORE_PASSWORD,
    };
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    global.fetch = vi.fn(async () => new Response(JSON.stringify({
      APIConnect: "DONE", element: [],
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      expect(result.pending).toBe(1);
      const savedAttempt = await prisma.paymentAttempt.findUnique({ where: { id: attempt.id } });
      expect(savedAttempt?.status).toBe(PaymentAttemptStatus.PENDING);
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    } finally {
      global.fetch = originalFetch;
      if (originalEnv.mode === undefined) delete process.env.SSLCOMMERZ_MODE; else process.env.SSLCOMMERZ_MODE = originalEnv.mode;
      if (originalEnv.storeId === undefined) delete process.env.SSLCOMMERZ_STORE_ID; else process.env.SSLCOMMERZ_STORE_ID = originalEnv.storeId;
      if (originalEnv.password === undefined) delete process.env.SSLCOMMERZ_STORE_PASSWORD; else process.env.SSLCOMMERZ_STORE_PASSWORD = originalEnv.password;
    }
  });

  it("does not treat undocumented SSLCommerz query statuses as terminal", async () => {
    const order = await createUnpaidOrder(CurrencyCode.BDT);
    const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
    const attempt = await prisma.paymentAttempt.create({
      data: {
        orderId: order.id, provider: PaymentProvider.SSLCOMMERZ,
        status: PaymentAttemptStatus.PENDING, amountMinor: order.totalMinor,
        currency: CurrencyCode.BDT, merchantReference: "SZ-SSL-UNKNOWN-" + suffix,
        idempotencyKey: "ssl-unknown-status-" + suffix,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    attemptIds.push(attempt.id);

    const originalFetch = global.fetch;
    const originalEnv = {
      mode: process.env.SSLCOMMERZ_MODE,
      storeId: process.env.SSLCOMMERZ_STORE_ID,
      password: process.env.SSLCOMMERZ_STORE_PASSWORD,
    };
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    global.fetch = vi.fn(async () => new Response(JSON.stringify({
      APIConnect: "DONE",
      element: [{ tran_id: attempt.merchantReference, status: "CANCELLED" }],
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

    try {
      const result = await reconcileExpiredPaymentAttempts(new NextRequest("https://shop.example/api/payments/reconcile"));
      // Earlier test cases deliberately leave other expired reservations pending;
      // reconciliation counters cover the whole test database, not just this order.
      expect(result.pending).toBeGreaterThanOrEqual(1);
      const savedAttempt = await prisma.paymentAttempt.findUnique({ where: { id: attempt.id } });
      expect(savedAttempt?.status).toBe(PaymentAttemptStatus.PENDING);
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    } finally {
      global.fetch = originalFetch;
      if (originalEnv.mode === undefined) delete process.env.SSLCOMMERZ_MODE; else process.env.SSLCOMMERZ_MODE = originalEnv.mode;
      if (originalEnv.storeId === undefined) delete process.env.SSLCOMMERZ_STORE_ID; else process.env.SSLCOMMERZ_STORE_ID = originalEnv.storeId;
      if (originalEnv.password === undefined) delete process.env.SSLCOMMERZ_STORE_PASSWORD; else process.env.SSLCOMMERZ_STORE_PASSWORD = originalEnv.password;
    }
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

  it("preserves an SSLCommerz success webhook that arrives before session persistence", async () => {
    vi.mocked(createProviderSession).mockClear();
    const order = await createUnpaidOrder(CurrencyCode.BDT);
    const key = "sslcommerz-early-webhook-key";
    const originalFetch = global.fetch;
    const originalEnv = {
      mode: process.env.SSLCOMMERZ_MODE,
      storeId: process.env.SSLCOMMERZ_STORE_ID,
      password: process.env.SSLCOMMERZ_STORE_PASSWORD,
    };
    process.env.SSLCOMMERZ_MODE = "sandbox";
    process.env.SSLCOMMERZ_STORE_ID = "sandbox-store";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "sandbox-password";
    global.fetch = vi.fn(async () => new Response(JSON.stringify({
      status: "VALID",
      tran_id: currentMerchantReference,
      bank_tran_id: "bank-early-" + order.id,
      amount: "25.99",
      currency: "BDT",
      risk_level: "0",
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

    let currentMerchantReference = "";
    vi.mocked(createProviderSession).mockImplementationOnce(async ({ merchantReference }) => {
      currentMerchantReference = merchantReference;
      const body = new URLSearchParams({
        val_id: "validation-early-" + order.id,
        tran_id: merchantReference,
      }).toString();
      const ipn = await handleSslCommerzIpn(new NextRequest("https://shop.example/api/payments/webhooks/sslcommerz", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      }));
      expect(ipn.status).toBe(200);
      return {
        providerSessionId: "ssl-session-early-" + order.id,
        redirectUrl: "https://sandbox.sslcommerz.com/gateway/early",
      };
    });

    try {
      const response = await initializePayment(request(order.id, key, "SSLCOMMERZ"));
      expect(response.status).toBe(200);
      const attempt = await prisma.paymentAttempt.findUnique({ where: { idempotencyKey: key } });
      attemptIds.push(attempt!.id);
      expect(attempt).toMatchObject({
        status: PaymentAttemptStatus.SUCCEEDED,
        providerTransactionId: "bank-early-" + order.id,
        providerSessionId: null,
      });
      expect(await prisma.order.findUnique({ where: { id: order.id }, select: { paymentStatus: true } }))
        .toMatchObject({ paymentStatus: PaymentStatus.PAID });
      expect(await prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
      expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: order.id, action: "payment.succeeded" } })).toBe(1);
    } finally {
      global.fetch = originalFetch;
      if (originalEnv.mode === undefined) delete process.env.SSLCOMMERZ_MODE; else process.env.SSLCOMMERZ_MODE = originalEnv.mode;
      if (originalEnv.storeId === undefined) delete process.env.SSLCOMMERZ_STORE_ID; else process.env.SSLCOMMERZ_STORE_ID = originalEnv.storeId;
      if (originalEnv.password === undefined) delete process.env.SSLCOMMERZ_STORE_PASSWORD; else process.env.SSLCOMMERZ_STORE_PASSWORD = originalEnv.password;
    }
  });

});
