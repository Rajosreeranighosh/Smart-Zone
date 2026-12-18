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

type SslCommerzTransaction = {
  status?: unknown; tran_id?: unknown; val_id?: unknown; amount?: unknown;
  currency?: unknown; bank_tran_id?: unknown; risk_level?: unknown;
};

function sslCommerzCredentials() {
  if (process.env.SSLCOMMERZ_MODE === "live") throw new Error("Live SSLCommerz reconciliation is disabled.");
  const storeId = process.env.SSLCOMMERZ_STORE_ID?.trim();
  const storePassword = process.env.SSLCOMMERZ_STORE_PASSWORD?.trim();
  if (!storeId || !storePassword) throw new Error("SSLCommerz sandbox credentials are not configured.");
  return { storeId, storePassword };
}

async function sslCommerzGet(parameters: URLSearchParams, validation = false): Promise<Record<string, unknown>> {
  const endpoint = validation ? "validationserverAPI.php" : "merchantTransIDvalidationAPI.php";
  const response = await fetch(
    "https://sandbox.sslcommerz.com/validator/api/" + endpoint + "?" + parameters.toString(),
    { method: "GET", cache: "no-store", signal: AbortSignal.timeout(15_000) },
  );
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("SSLCommerz transaction query failed.");
  }
  return body as Record<string, unknown>;
}

function sslAmountMinor(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
}

async function settleSslCommerzSucceeded(request: NextRequest, candidate: {
  id: string; orderId: string; merchantReference: string; amountMinor: bigint; currency: CurrencyCode;
}, verified: SslCommerzTransaction) {
  if (verified.tran_id !== candidate.merchantReference
    || typeof verified.val_id !== "string" || !verified.val_id
    || typeof verified.bank_tran_id !== "string" || !verified.bank_tran_id
    || !["VALID", "VALIDATED"].includes(String(verified.status))
    || sslAmountMinor(verified.amount) !== candidate.amountMinor
    || verified.currency !== "BDT" || candidate.currency !== CurrencyCode.BDT
    || verified.risk_level === "1" || verified.risk_level === 1) return "mismatch" as const;

  // Preserve narrowed provider identifiers across the transaction callback.
  const validationId = verified.val_id;
  const bankTransactionId = verified.bank_tran_id;
  const payableStatuses: PaymentStatus[] = [
    PaymentStatus.UNPAID, PaymentStatus.PENDING, PaymentStatus.FAILED,
  ];
  const eventId = "ssl-" + validationId;
  const payloadSha256 = createHash("sha256").update(JSON.stringify(verified)).digest("hex");
  return prisma.$transaction(async (tx) => {
    const existing = await tx.paymentEvent.findUnique({
      where: { provider_providerEventId: { provider: PaymentProvider.SSLCOMMERZ, providerEventId: eventId } },
      select: { id: true },
    });
    if (existing) return "duplicate" as const;
    const attempt = await tx.paymentAttempt.findUnique({ where: { id: candidate.id }, include: { order: true } });
    if (!attempt || attempt.provider !== PaymentProvider.SSLCOMMERZ
      || attempt.status !== PaymentAttemptStatus.PENDING
      || !attempt.expiresAt || attempt.expiresAt > new Date()
      || attempt.merchantReference !== candidate.merchantReference
      || attempt.amountMinor !== candidate.amountMinor || attempt.currency !== CurrencyCode.BDT
      || attempt.providerTransactionId !== null
      || attempt.order.totalMinor !== candidate.amountMinor || attempt.order.currency !== CurrencyCode.BDT
      || attempt.order.status === "CANCELLED"
      || !payableStatuses.includes(attempt.order.paymentStatus)) {
      return "stale" as const;
    }
    await tx.paymentEvent.create({ data: {
      orderId: attempt.orderId, provider: PaymentProvider.SSLCOMMERZ, providerEventId: eventId,
      eventType: "transaction.reconciled", payloadSha256,
    } });
    const claimed = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.PENDING, providerTransactionId: null },
      data: { status: PaymentAttemptStatus.SUCCEEDED, providerTransactionId: bankTransactionId },
    });
    if (claimed.count !== 1) throw new Error("SSLCommerz attempt changed during reconciliation.");
    const orderChanged = await tx.order.updateMany({
      where: { id: attempt.orderId, status: { not: "CANCELLED" },
        paymentStatus: { in: [PaymentStatus.UNPAID, PaymentStatus.PENDING, PaymentStatus.FAILED] } },
      data: { paymentStatus: PaymentStatus.PAID },
    });
    if (orderChanged.count !== 1) throw new Error("Order changed during SSLCommerz reconciliation.");
    await writeAuditLog(request, {
      action: "payment.succeeded.reconciled", entityType: "order", entityId: attempt.orderId,
      metadata: { paymentAttemptId: attempt.id, provider: PaymentProvider.SSLCOMMERZ,
        validationId, bankTransactionId,
        amountMinor: candidate.amountMinor.toString(), currency: "BDT" },
    }, tx);
    return "succeeded" as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function settleSslCommerzTerminalFailure(request: NextRequest, candidate: {
  id: string; orderId: string; merchantReference: string; amountMinor: bigint; currency: CurrencyCode;
}, statuses: string[]) {
  const eventId = "ssl-terminal-" + createHash("sha256")
    .update(candidate.merchantReference + ":" + [...statuses].sort().join(","))
    .digest("hex");
  const payloadSha256 = createHash("sha256").update(statuses.join(",")).digest("hex");
  return prisma.$transaction(async (tx) => {
    const existing = await tx.paymentEvent.findUnique({
      where: { provider_providerEventId: { provider: PaymentProvider.SSLCOMMERZ, providerEventId: eventId } },
      select: { id: true },
    });
    if (existing) return "duplicate" as const;
    const attempt = await tx.paymentAttempt.findUnique({
      where: { id: candidate.id }, include: { order: true },
    });
    if (!attempt || attempt.provider !== PaymentProvider.SSLCOMMERZ
      || attempt.status !== PaymentAttemptStatus.PENDING
      || !attempt.expiresAt || attempt.expiresAt > new Date()
      || attempt.merchantReference !== candidate.merchantReference
      || attempt.amountMinor !== candidate.amountMinor || attempt.currency !== CurrencyCode.BDT
      || attempt.order.totalMinor !== candidate.amountMinor || attempt.order.currency !== CurrencyCode.BDT
      || attempt.order.status === "CANCELLED"
      || (attempt.order.paymentStatus !== PaymentStatus.UNPAID
        && attempt.order.paymentStatus !== PaymentStatus.PENDING
        && attempt.order.paymentStatus !== PaymentStatus.FAILED)) {
      return "stale" as const;
    }
    await tx.paymentEvent.create({ data: {
      orderId: attempt.orderId, provider: PaymentProvider.SSLCOMMERZ,
      providerEventId: eventId, eventType: "transaction.terminal_failure.reconciled", payloadSha256,
    } });
    const claimed = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
      data: { status: PaymentAttemptStatus.CANCELLED },
    });
    if (claimed.count !== 1) throw new Error("SSLCommerz attempt changed during terminal reconciliation.");
    await tx.order.updateMany({
      where: { id: attempt.orderId, status: { not: "CANCELLED" },
        paymentStatus: { in: [PaymentStatus.UNPAID, PaymentStatus.PENDING, PaymentStatus.FAILED] } },
      data: { paymentStatus: PaymentStatus.FAILED },
    });
    await writeAuditLog(request, {
      action: "payment.terminal_failure.reconciled", entityType: "order", entityId: attempt.orderId,
      metadata: { paymentAttemptId: attempt.id, provider: PaymentProvider.SSLCOMMERZ,
        merchantReference: attempt.merchantReference, terminalStatuses: [...statuses].sort() },
    }, tx);
    return "cancelled" as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function reconcileSslCommerzAttempt(request: NextRequest, candidate: {
  id: string; orderId: string; merchantReference: string; amountMinor: bigint; currency: CurrencyCode;
}) {
  if (candidate.currency !== CurrencyCode.BDT) return "mismatch" as const;
  const { storeId, storePassword } = sslCommerzCredentials();
  const query = new URLSearchParams({
    tran_id: candidate.merchantReference, store_id: storeId, store_passwd: storePassword, v: "1", format: "json",
  });
  const result = await sslCommerzGet(query);
  if (result.APIConnect !== "DONE" || !Array.isArray(result.element)) return "unavailable" as const;
  const matching = (result.element as SslCommerzTransaction[])
    .filter((item) => item && item.tran_id === candidate.merchantReference);
  const successful = matching.filter((item) => ["VALID", "VALIDATED"].includes(String(item.status)));
  const uniqueSuccessful = [...new Map(successful.filter((item) => typeof item.val_id === "string")
    .map((item) => [String(item.val_id), item])).values()];
  if (uniqueSuccessful.length === 0) {
    // Provider query states can be non-terminal or newly introduced. Never
    // infer failure from an unfamiliar status; leave matched transactions pending.
    const terminalStatuses = matching.map((item) => String(item.status).trim().toUpperCase());
    // The official transaction-query API documents FAILED as its failed
    // transaction state. Do not infer terminality from callback-only or
    // undocumented values such as CANCELLED, INVALID, or EXPIRED.
    const hasOnlyDocumentedFailures = matching.length > 0
      && terminalStatuses.every((status) => status === "FAILED");
    if (hasOnlyDocumentedFailures) {
      return settleSslCommerzTerminalFailure(request, candidate, terminalStatuses);
    }
    // No matching provider record is inconclusive after an ambiguous timeout.
    // Keep the reservation active for manual/provider-side investigation.
    return "pending" as const;
  }
  if (uniqueSuccessful.length !== 1) return "ambiguous" as const;
  const transaction = uniqueSuccessful[0];
  if (sslAmountMinor(transaction.amount) !== candidate.amountMinor || transaction.currency !== "BDT"
    || transaction.risk_level === "1" || transaction.risk_level === 1
    || typeof transaction.val_id !== "string" || !transaction.val_id) return "mismatch" as const;
  const validationParameters = new URLSearchParams({
    val_id: transaction.val_id, store_id: storeId, store_passwd: storePassword, v: "1", format: "json",
  });
  const verified = await sslCommerzGet(validationParameters, true) as SslCommerzTransaction;
  if (verified.val_id !== transaction.val_id) return "mismatch" as const;
  return settleSslCommerzSucceeded(request, candidate, verified);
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
      || attempt.currency !== CurrencyCode.USD
      || attempt.order.totalMinor !== candidate.amountMinor
      || attempt.order.currency !== CurrencyCode.USD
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
  id: string; orderId: string; providerSessionId: string; amountMinor: bigint; currency: CurrencyCode;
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
      || attempt.amountMinor !== candidate.amountMinor
      || attempt.currency !== CurrencyCode.USD || candidate.currency !== CurrencyCode.USD
      || attempt.order.totalMinor !== candidate.amountMinor
      || attempt.order.currency !== CurrencyCode.USD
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
  const [stripeCandidates, sslCommerzCandidates] = await Promise.all([
    prisma.paymentAttempt.findMany({
      where: { provider: PaymentProvider.STRIPE, status: PaymentAttemptStatus.PENDING, expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" }, take: 25,
      select: { id: true, orderId: true, provider: true, merchantReference: true,
        providerSessionId: true, amountMinor: true, currency: true },
    }),
    prisma.paymentAttempt.findMany({
      where: { provider: PaymentProvider.SSLCOMMERZ, status: PaymentAttemptStatus.PENDING, expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" }, take: 25,
      select: { id: true, orderId: true, provider: true, merchantReference: true,
        providerSessionId: true, amountMinor: true, currency: true },
    }),
  ]);
  const counts = {
    examined: stripeCandidates.length + sslCommerzCandidates.length,
    succeeded: 0, cancelled: 0, pending: 0, skipped: 0, failed: 0,
  };

  for (const candidate of stripeCandidates) {
    if (!candidate.providerSessionId) {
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
  for (const candidate of sslCommerzCandidates) {
    try {
      const result = await reconcileSslCommerzAttempt(request, candidate);
      if (result === "succeeded") counts.succeeded++;
      else if (result === "cancelled") counts.cancelled++;
      else if (result === "pending") counts.pending++;
      else if (result === "duplicate" || result === "stale") counts.skipped++;
      else counts.failed++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}
