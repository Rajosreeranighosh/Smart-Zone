import "server-only";

import { createHash } from "node:crypto";
import { verifyStripeWebhookSignature } from "@/app/lib/payment-signature";
import { CurrencyCode, PaymentAttemptStatus, PaymentProvider, PaymentStatus, Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { prisma } from "@/app/lib/prisma";
import { writeAuditLog } from "@/app/lib/audit-log";
import { readBoundedBody } from "@/app/lib/request-body";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Payment webhook is not configured.");
  return value;
}

function parseMinorAmount(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const normalized = String(value).trim();
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
}

type VerifiedPayment = {
  provider: PaymentProvider;
  providerEventId: string;
  eventType: string;
  payloadSha256: string;
  merchantReference: string;
  transactionId: string;
  amountMinor: bigint;
  currency: CurrencyCode;
};

async function applyVerifiedPayment(request: NextRequest, payment: VerifiedPayment) {
  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const priorEvent = await tx.paymentEvent.findUnique({
        where: { provider_providerEventId: {
          provider: payment.provider,
          providerEventId: payment.providerEventId,
        } },
        select: { id: true },
      });
      if (priorEvent) return "duplicate" as const;

      const attempt = await tx.paymentAttempt.findUnique({
        where: { merchantReference: payment.merchantReference },
        include: { order: true },
      });
      if (attempt && attempt.provider === payment.provider
        && attempt.status === PaymentAttemptStatus.SUCCEEDED
        && attempt.providerTransactionId === payment.transactionId
        && attempt.amountMinor === payment.amountMinor
        && attempt.currency === payment.currency
        && attempt.order.totalMinor === payment.amountMinor
        && attempt.order.currency === payment.currency) {
        await tx.paymentEvent.create({ data: {
          orderId: attempt.orderId, provider: payment.provider, providerEventId: payment.providerEventId,
          eventType: payment.eventType, payloadSha256: payment.payloadSha256,
        } });
        return "duplicate" as const;
      }

      if (!attempt || attempt.provider !== payment.provider
        || attempt.status !== PaymentAttemptStatus.PENDING
        || attempt.providerTransactionId !== null
        || attempt.amountMinor !== payment.amountMinor
        || attempt.currency !== payment.currency
        || attempt.order.totalMinor !== payment.amountMinor
        || attempt.order.currency !== payment.currency
        || attempt.order.status === "CANCELLED"
        || attempt.order.paymentStatus === PaymentStatus.PAID
        || attempt.order.paymentStatus === PaymentStatus.REFUNDED) {
        return "rejected" as const;
      }

      await tx.paymentEvent.create({
        data: {
          orderId: attempt.orderId,
          provider: payment.provider,
          providerEventId: payment.providerEventId,
          eventType: payment.eventType,
          payloadSha256: payment.payloadSha256,
        },
      });

      const claimed = await tx.paymentAttempt.updateMany({
        where: {
          id: attempt.id,
          status: PaymentAttemptStatus.PENDING,
          providerTransactionId: null,
        },
        data: {
          status: PaymentAttemptStatus.SUCCEEDED,
          providerTransactionId: payment.transactionId,
        },
      });
      if (claimed.count !== 1) throw new Error("Payment attempt changed during confirmation.");

      const orderChanged = await tx.order.updateMany({
        where: {
          id: attempt.orderId,
          status: { not: "CANCELLED" },
          paymentStatus: { in: [PaymentStatus.UNPAID, PaymentStatus.PENDING, PaymentStatus.FAILED] },
        },
        data: { paymentStatus: PaymentStatus.PAID },
      });
      if (orderChanged.count !== 1) throw new Error("Order changed during payment confirmation.");

      await writeAuditLog(request, {
        action: "payment.succeeded",
        entityType: "order",
        entityId: attempt.orderId,
        metadata: {
          paymentAttemptId: attempt.id,
          provider: payment.provider,
          providerEventId: payment.providerEventId,
          transactionId: payment.transactionId,
          currency: payment.currency,
          amountMinor: payment.amountMinor.toString(),
        },
      }, tx);
      return "applied" as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return outcome;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const duplicate = await prisma.paymentEvent.findUnique({
        where: { provider_providerEventId: { provider: payment.provider, providerEventId: payment.providerEventId } },
        select: { id: true },
      });
      return duplicate ? "duplicate" as const : "rejected" as const;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return "retry" as const;
    }
    throw error;
  }
}

export async function handleSslCommerzIpn(request: NextRequest) {
  const rawBody = await readBoundedBody(request, 64_000);
  if (rawBody === null) return { status: 413, body: "Payload too large." };
  const form = new URLSearchParams(rawBody);
  const value = (key: string) => form.get(key) ?? "";
  const validationId = value("val_id");
  const merchantReference = value("tran_id");
  if (!validationId || validationId.length > 128 || !merchantReference || merchantReference.length > 128) {
    return { status: 400, body: "Invalid notification." };
  }

  const attempt = await prisma.paymentAttempt.findUnique({
    where: { merchantReference },
    select: { id: true, provider: true, status: true, currency: true, amountMinor: true },
  });
  if (!attempt || attempt.provider !== PaymentProvider.SSLCOMMERZ || attempt.status !== PaymentAttemptStatus.PENDING) {
    return { status: 200, body: "Ignored." };
  }

  const storeId = requiredEnv("SSLCOMMERZ_STORE_ID");
  const storePassword = requiredEnv("SSLCOMMERZ_STORE_PASSWORD");
  const mode = process.env.SSLCOMMERZ_MODE === "live" ? "live" : "sandbox";
  if (mode === "live") throw new Error("Live SSLCommerz validation is disabled.");
  const validationUrl = "https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php";
  const validationForm = new URLSearchParams({
    val_id: validationId,
    store_id: storeId,
    store_passwd: storePassword,
    v: "1",
    format: "json",
  });
  const response = await fetch(validationUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: validationForm,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok || !result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("SSLCommerz validation service unavailable.");
  }
  const verified = result as Record<string, unknown>;
  const amountMinor = parseMinorAmount(verified.amount);
  if (!["VALID", "VALIDATED"].includes(String(verified.status)) || verified.tran_id !== merchantReference
    || typeof verified.bank_tran_id !== "string" || !verified.bank_tran_id
    || amountMinor === null || amountMinor !== attempt.amountMinor
    || verified.currency !== attempt.currency) {
    return { status: 400, body: "Payment validation failed." };
  }
  if (verified.risk_level === "1" || verified.risk_level === 1) {
    return { status: 400, body: "Payment requires risk review." };
  }

  const payloadSha256 = createHash("sha256").update(rawBody).digest("hex");
  const outcome = await applyVerifiedPayment(request, {
    provider: PaymentProvider.SSLCOMMERZ,
    providerEventId: "ssl-" + validationId,
    eventType: "ipn.payment.validated",
    payloadSha256,
    merchantReference,
    transactionId: verified.bank_tran_id,
    amountMinor,
    currency: attempt.currency,
  });
  if (outcome === "retry") return { status: 503, body: "Payment notification temporarily unavailable." };
  if (outcome === "rejected") return { status: 409, body: "Payment does not match an active order." };
  return { status: 200, body: outcome === "duplicate" ? "Already processed." : "OK" };
}

async function recordRetryablePaymentFailure(request: NextRequest, payment: {
  providerEventId: string;
  eventType: string;
  payloadSha256: string;
  merchantReference: string;
  transactionId: string;
  amountMinor: bigint;
}) {
  try {
    return await prisma.$transaction(async (tx) => {
      const priorEvent = await tx.paymentEvent.findUnique({
        where: { provider_providerEventId: {
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
        } },
        select: { id: true },
      });
      if (priorEvent) return "duplicate" as const;

      const attempt = await tx.paymentAttempt.findUnique({
        where: { merchantReference: payment.merchantReference },
        include: { order: true },
      });
      if (!attempt || attempt.provider !== PaymentProvider.STRIPE
        || attempt.providerSessionId !== payment.transactionId
        || attempt.amountMinor !== payment.amountMinor
        || attempt.currency !== CurrencyCode.USD
        || attempt.order.totalMinor !== payment.amountMinor
        || attempt.order.currency !== CurrencyCode.USD) {
        return "rejected" as const;
      }

      await tx.paymentEvent.create({
        data: {
          orderId: attempt.orderId,
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
          eventType: payment.eventType,
          payloadSha256: payment.payloadSha256,
        },
      });

      // payment_intent.payment_failed is not terminal: Stripe can retry the
      // same PaymentIntent, which may later emit payment_intent.succeeded.
      if (attempt.status !== PaymentAttemptStatus.PENDING
        || attempt.order.status === "CANCELLED"
        || attempt.order.paymentStatus !== PaymentStatus.PENDING) {
        return "stale" as const;
      }

      await writeAuditLog(request, {
        action: "payment.failed_attempt",
        entityType: "order",
        entityId: attempt.orderId,
        metadata: {
          paymentAttemptId: attempt.id,
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
          paymentIntentId: payment.transactionId,
          currency: CurrencyCode.USD,
          amountMinor: payment.amountMinor.toString(),
        },
      }, tx);
      return "recorded" as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const duplicate = await prisma.paymentEvent.findUnique({
        where: { provider_providerEventId: {
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
        } },
        select: { id: true },
      });
      return duplicate ? "duplicate" as const : "rejected" as const;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return "retry" as const;
    throw error;
  }
}

async function applyFailedPayment(request: NextRequest, payment: {
  providerEventId: string;
  eventType: string;
  payloadSha256: string;
  merchantReference: string;
  transactionId: string;
  amountMinor: bigint;
  attemptStatus: Extract<PaymentAttemptStatus, "FAILED" | "CANCELLED">;
}) {
  try {
    return await prisma.$transaction(async (tx) => {
      const priorEvent = await tx.paymentEvent.findUnique({
        where: { provider_providerEventId: {
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
        } },
        select: { id: true },
      });
      if (priorEvent) return "duplicate" as const;

      const attempt = await tx.paymentAttempt.findUnique({
        where: { merchantReference: payment.merchantReference },
        include: { order: true },
      });
      if (attempt && attempt.provider === PaymentProvider.STRIPE
        && attempt.status === payment.attemptStatus
        && attempt.providerSessionId === payment.transactionId
        && attempt.amountMinor === payment.amountMinor
        && attempt.currency === CurrencyCode.USD
        && attempt.order.totalMinor === payment.amountMinor) {
        await tx.paymentEvent.create({ data: {
          orderId: attempt.orderId, provider: PaymentProvider.STRIPE, providerEventId: payment.providerEventId,
          eventType: payment.eventType, payloadSha256: payment.payloadSha256,
        } });
        return "duplicate" as const;
      }

      if (!attempt || attempt.provider !== PaymentProvider.STRIPE
        || attempt.status !== PaymentAttemptStatus.PENDING
        || attempt.providerSessionId !== payment.transactionId
        || attempt.amountMinor !== payment.amountMinor
        || attempt.order.totalMinor !== payment.amountMinor
        || attempt.currency !== CurrencyCode.USD
        || attempt.order.currency !== CurrencyCode.USD
        || attempt.order.status === "CANCELLED"
        || attempt.order.paymentStatus !== PaymentStatus.PENDING) {
        return "rejected" as const;
      }

      await tx.paymentEvent.create({
        data: {
          orderId: attempt.orderId,
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
          eventType: payment.eventType,
          payloadSha256: payment.payloadSha256,
        },
      });
      const claimed = await tx.paymentAttempt.updateMany({
        where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
        data: { status: payment.attemptStatus },
      });
      if (claimed.count !== 1) throw new Error("Payment attempt changed during failure processing.");

      const orderChanged = await tx.order.updateMany({
        where: {
          id: attempt.orderId,
          status: { not: "CANCELLED" },
          paymentStatus: PaymentStatus.PENDING,
        },
        data: { paymentStatus: PaymentStatus.FAILED },
      });
      if (orderChanged.count !== 1) throw new Error("Order changed during failure processing.");

      await writeAuditLog(request, {
        action: payment.attemptStatus === PaymentAttemptStatus.CANCELLED ? "payment.cancelled" : "payment.failed",
        entityType: "order",
        entityId: attempt.orderId,
        metadata: {
          paymentAttemptId: attempt.id,
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
          paymentIntentId: payment.transactionId,
          currency: CurrencyCode.USD,
          amountMinor: payment.amountMinor.toString(),
        },
      }, tx);
      return "applied" as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const duplicate = await prisma.paymentEvent.findUnique({
        where: { provider_providerEventId: {
          provider: PaymentProvider.STRIPE,
          providerEventId: payment.providerEventId,
        } },
        select: { id: true },
      });
      return duplicate ? "duplicate" as const : "rejected" as const;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return "retry" as const;
    throw error;
  }
}

export async function handleStripeWebhook(request: NextRequest) {
  const rawBody = await readBoundedBody(request, 256_000);
  if (rawBody === null) return { status: 413, body: "Payload too large." };
  const signature = request.headers.get("stripe-signature") ?? "";
  const secret = requiredEnv("STRIPE_WEBHOOK_SECRET");
  if (!verifyStripeWebhookSignature(rawBody, signature, secret)) {
    return { status: 400, body: "Invalid signature." };
  }

  let event: unknown;
  try { event = JSON.parse(rawBody); } catch {
    return { status: 400, body: "Invalid event payload." };
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) return { status: 400, body: "Invalid event payload." };
  const envelope = event as Record<string, unknown>;
  if (typeof envelope.id !== "string" || typeof envelope.type !== "string") return { status: 400, body: "Invalid event identity." };
  const isSuccess = envelope.type === "payment_intent.succeeded";
  const isFailure = envelope.type === "payment_intent.payment_failed";
  const isCancelled = envelope.type === "payment_intent.canceled";
  if (!isSuccess && !isFailure && !isCancelled) return { status: 200, body: "Ignored." };
  const data = envelope.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return { status: 400, body: "Invalid payment object." };
  const object = (data as Record<string, unknown>).object;
  if (!object || typeof object !== "object" || Array.isArray(object)) return { status: 400, body: "Invalid payment object." };
  const intent = object as Record<string, unknown>;
  const metadata = intent.metadata;
  const eventAmount = isSuccess ? intent.amount_received : intent.amount;
  if (typeof intent.id !== "string" || typeof eventAmount !== "number"
    || !Number.isSafeInteger(eventAmount) || typeof intent.currency !== "string"
    || !metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { status: 400, body: "Invalid payment details." };
  }
  const meta = metadata as Record<string, unknown>;
  const expectedStatus = isSuccess ? "succeeded" : isCancelled ? "canceled" : "requires_payment_method";
  if (typeof meta.merchantReference !== "string" || typeof meta.orderId !== "string"
    || intent.status !== expectedStatus || eventAmount <= 0) {
    return { status: 400, body: "Payment details are incomplete." };
  }
  const attempt = await prisma.paymentAttempt.findUnique({
    where: { merchantReference: meta.merchantReference },
    select: { id: true, orderId: true, provider: true, providerSessionId: true, currency: true },
  });
  if (!attempt || attempt.provider !== PaymentProvider.STRIPE
    || attempt.providerSessionId !== intent.id || attempt.orderId !== meta.orderId
    || attempt.currency !== CurrencyCode.USD || intent.currency.toLowerCase() !== "usd") {
    return { status: 400, body: "Payment does not match a local attempt." };
  }

  const eventDetails = {
    providerEventId: envelope.id,
    eventType: envelope.type,
    payloadSha256: createHash("sha256").update(rawBody).digest("hex"),
    merchantReference: meta.merchantReference,
    transactionId: intent.id,
    amountMinor: BigInt(eventAmount),
  };
  const outcome = isSuccess
    ? await applyVerifiedPayment(request, {
      provider: PaymentProvider.STRIPE,
      ...eventDetails,
      currency: CurrencyCode.USD,
    })
    : isFailure
      ? await recordRetryablePaymentFailure(request, eventDetails)
      : await applyFailedPayment(request, {
        ...eventDetails,
        attemptStatus: PaymentAttemptStatus.CANCELLED,
      });
  if (outcome === "retry") return { status: 503, body: "Payment notification temporarily unavailable." };
  if (outcome === "rejected") return { status: 409, body: "Payment does not match an active order." };
  return { status: 200, body: outcome === "duplicate" ? "Already processed." : "OK" };
}
