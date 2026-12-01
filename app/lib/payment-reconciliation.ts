import "server-only";

import { createHash } from "node:crypto";
import { CurrencyCode, PaymentAttemptStatus, PaymentProvider, PaymentStatus, Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";
import { prisma } from "@/app/lib/prisma";
import { writeAuditLog } from "@/app/lib/audit-log";

type StripeIntent = {
  id?: unknown;
  status?: unknown;
  amount?: unknown;
  amount_received?: unknown;
  currency?: unknown;
  metadata?: unknown;
};

function stripeSecret(): string {
  const secret = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secret || !secret.startsWith("sk_test_")) {
    throw new Error("Stripe reconciliation is available only with a test-mode secret.");
  }
  return secret;
}

async function stripeRequest(intentId: string, cancel = false): Promise<StripeIntent> {
  const endpoint = "https://api.stripe.com/v1/payment_intents/" + encodeURIComponent(intentId) + (cancel ? "/cancel" : "");
  const response = await fetch(endpoint, {
    method: cancel ? "POST" : "GET",
    headers: { Authorization: "Bearer " + stripeSecret() },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Stripe reconciliation request failed.");
  }
  return body as StripeIntent;
}

function metadataOf(intent: StripeIntent): Record<string, unknown> | null {
  return intent.metadata && typeof intent.metadata === "object" && !Array.isArray(intent.metadata)
    ? intent.metadata as Record<string, unknown>
    : null;
}

async function settleSucceeded(request: NextRequest, candidate: {
  id: string; orderId: string; merchantReference: string; providerSessionId: string;
  amountMinor: bigint; currency: CurrencyCode;
}, intent: StripeIntent) {
  const metadata = metadataOf(intent);
  if (intent.id !== candidate.providerSessionId || intent.status !== "succeeded"
    || typeof intent.amount_received !== "number" || !Number.isSafeInteger(intent.amount_received)
    || BigInt(intent.amount_received) !== candidate.amountMinor
    || intent.currency !== "usd" || candidate.currency !== CurrencyCode.USD
    || metadata?.merchantReference !== candidate.merchantReference
    || metadata?.orderId !== candidate.orderId) return "mismatch" as const;

  const eventId = "reconcile_" + candidate.providerSessionId + "_succeeded";
  const payloadSha256 = createHash("sha256").update(JSON.stringify(intent)).digest("hex");
  return prisma.$transaction(async (tx) => {
    const existing = await tx.paymentEvent.findUnique({
      where: { provider_providerEventId: { provider: PaymentProvider.STRIPE, providerEventId: eventId } },
      select: { id: true },
    });
    if (existing) return "duplicate" as const;
    const attempt = await tx.paymentAttempt.findUnique({
      where: { id: candidate.id }, include: { order: true },
    });
    if (!attempt || attempt.status !== PaymentAttemptStatus.PENDING
      || !attempt.expiresAt || attempt.expiresAt > new Date()
      || attempt.providerSessionId !== candidate.providerSessionId
      || attempt.amountMinor !== candidate.amountMinor
      || attempt.providerTransactionId !== null
      || attempt.order.paymentStatus === PaymentStatus.PAID
      || attempt.order.paymentStatus === PaymentStatus.REFUNDED
      || attempt.order.status === "CANCELLED") return "stale" as const;

    await tx.paymentEvent.create({ data: {
      orderId: attempt.orderId, provider: PaymentProvider.STRIPE, providerEventId: eventId,
      eventType: "payment_intent.succeeded.reconciled", payloadSha256,
    } });
    const claimed = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.PENDING, providerTransactionId: null },
      data: { status: PaymentAttemptStatus.SUCCEEDED, providerTransactionId: candidate.providerSessionId },
    });
    if (claimed.count !== 1) throw new Error("Payment attempt changed during reconciliation.");
    const orderChanged = await tx.order.updateMany({
      where: { id: attempt.orderId, status: { not: "CANCELLED" },
        paymentStatus: { in: [PaymentStatus.UNPAID, PaymentStatus.PENDING, PaymentStatus.FAILED] } },
      data: { paymentStatus: PaymentStatus.PAID },
    });
    if (orderChanged.count !== 1) throw new Error("Order changed during reconciliation.");
    await writeAuditLog(request, {
      action: "payment.succeeded.reconciled", entityType: "order", entityId: attempt.orderId,
      metadata: { paymentAttemptId: attempt.id, provider: PaymentProvider.STRIPE,
        providerIntentId: candidate.providerSessionId, amountMinor: candidate.amountMinor.toString(), currency: "USD" },
    }, tx);
    return "succeeded" as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function settleCanceled(request: NextRequest, candidate: {
  id: string; orderId: string; providerSessionId: string; amountMinor: bigint;
}, intent: StripeIntent) {
  if (intent.id !== candidate.providerSessionId || intent.status !== "canceled"
    || typeof intent.amount !== "number" || !Number.isSafeInteger(intent.amount)
    || BigInt(intent.amount) !== candidate.amountMinor || intent.currency !== "usd") return "not_canceled" as const;
  const eventId = "reconcile_" + candidate.providerSessionId + "_canceled";
  const payloadSha256 = createHash("sha256").update(JSON.stringify(intent)).digest("hex");
  return prisma.$transaction(async (tx) => {
    const existing = await tx.paymentEvent.findUnique({
      where: { provider_providerEventId: { provider: PaymentProvider.STRIPE, providerEventId: eventId } },
      select: { id: true },
    });
    if (existing) return "duplicate" as const;
    const attempt = await tx.paymentAttempt.findUnique({ where: { id: candidate.id }, include: { order: true } });
    if (!attempt || attempt.status !== PaymentAttemptStatus.PENDING
      || !attempt.expiresAt || attempt.expiresAt > new Date()
      || attempt.providerSessionId !== candidate.providerSessionId
      || attempt.order.status === "CANCELLED"
      || attempt.order.paymentStatus !== PaymentStatus.PENDING) return "stale" as const;
    await tx.paymentEvent.create({ data: {
      orderId: attempt.orderId, provider: PaymentProvider.STRIPE, providerEventId: eventId,
      eventType: "payment_intent.canceled.reconciled", payloadSha256,
    } });
    const claimed = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
      data: { status: PaymentAttemptStatus.CANCELLED },
    });
    if (claimed.count !== 1) throw new Error("Payment attempt changed during reconciliation.");
    await tx.order.updateMany({
      where: { id: attempt.orderId, paymentStatus: PaymentStatus.PENDING },
      data: { paymentStatus: PaymentStatus.FAILED },
    });
    await writeAuditLog(request, {
      action: "payment.cancelled.reconciled", entityType: "order", entityId: attempt.orderId,
      metadata: { paymentAttemptId: attempt.id, provider: PaymentProvider.STRIPE,
        providerIntentId: candidate.providerSessionId },
    }, tx);
    return "cancelled" as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function reconcileExpiredPaymentAttempts(request: NextRequest) {
  const now = new Date();
  const [candidates, sslCommerzExpiredCount] = await Promise.all([
    prisma.paymentAttempt.findMany({
      where: { provider: PaymentProvider.STRIPE, status: PaymentAttemptStatus.PENDING, expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" },
      take: 50,
      select: { id: true, orderId: true, provider: true, merchantReference: true,
        providerSessionId: true, amountMinor: true, currency: true },
    }),
    prisma.paymentAttempt.count({
      where: { provider: PaymentProvider.SSLCOMMERZ, status: PaymentAttemptStatus.PENDING, expiresAt: { lte: now } },
    }),
  ]);
  const counts = {
    examined: candidates.length + sslCommerzExpiredCount,
    succeeded: 0, cancelled: 0, pending: 0, skipped: sslCommerzExpiredCount, failed: 0,
  };

  for (const candidate of candidates) {
    if (candidate.provider !== PaymentProvider.STRIPE || !candidate.providerSessionId) {
      // SSLCommerz has no safe cancellation lookup in this integration. Keep it pending
      // until a validated IPN or a manual provider-side review resolves the transaction.
      counts.skipped++;
      continue;
    }
    try {
      let intent = await stripeRequest(candidate.providerSessionId);
      const metadata = metadataOf(intent);
      if (intent.id !== candidate.providerSessionId || metadata?.merchantReference !== candidate.merchantReference
        || metadata?.orderId !== candidate.orderId) {
        counts.failed++;
        continue;
      }
      if (intent.status === "succeeded") {
        const result = await settleSucceeded(request, candidate as typeof candidate & { providerSessionId: string }, intent);
        if (result === "succeeded") counts.succeeded++;
        else if (result === "duplicate" || result === "stale") counts.skipped++;
        else counts.failed++;
        continue;
      }
      if (intent.status === "canceled") {
        const result = await settleCanceled(request, candidate as typeof candidate & { providerSessionId: string }, intent);
        if (result === "cancelled") counts.cancelled++;
        else counts.skipped++;
        continue;
      }
      if (["requires_payment_method", "requires_confirmation", "requires_action", "requires_capture"].includes(String(intent.status))) {
        intent = await stripeRequest(candidate.providerSessionId, true);
        const result = await settleCanceled(request, candidate as typeof candidate & { providerSessionId: string }, intent);
        if (result === "cancelled") counts.cancelled++;
        else counts.pending++;
        continue;
      }
      // Processing and unknown provider states are never expired locally.
      counts.pending++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}
