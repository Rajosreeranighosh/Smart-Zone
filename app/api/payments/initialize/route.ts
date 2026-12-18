import { CurrencyCode, PaymentAttemptStatus, PaymentProvider, Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/app/lib/prisma";
import { writeAuditLog } from "@/app/lib/audit-log";
import { createProviderSession } from "@/app/lib/payment-providers";
import { newMerchantReference } from "@/app/lib/payment-reference";
import { readBoundedBody } from "@/app/lib/request-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== request.nextUrl.origin) return error("Invalid request origin.", 403);

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
    return error("A valid Idempotency-Key header is required.", 400);
  }

  const rawBody = await readBoundedBody(request, 16_000);
  if (rawBody === null) return error("Request body is too large.", 413);
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return error("Request body must be valid JSON.", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Invalid request body.", 400);
  const input = body as { orderId?: unknown; provider?: unknown; customerEmail?: unknown };
  if (typeof input.orderId !== "string" || input.orderId.length < 1 || input.orderId.length > 128
    || typeof input.customerEmail !== "string" || input.customerEmail.length > 254
    || (input.provider !== "SSLCOMMERZ" && input.provider !== "STRIPE")) {
    return error("A valid order ID and payment provider are required.", 400);
  }

  try {
    const order = await prisma.order.findUnique({ where: { id: input.orderId } });
    if (!order) return error("Order not found.", 404);
    if (input.customerEmail.trim().toLowerCase() !== order.customerEmail) return error("Order not found.", 404);
    if (order.status === "CANCELLED") return error("Cancelled orders cannot be paid.", 409);
    if (order.paymentStatus === "PAID") return error("This order is already paid.", 409);
    if (order.paymentStatus === "REFUNDED") return error("This order has been refunded.", 409);

    const provider = input.provider as PaymentProvider;
    if ((provider === "SSLCOMMERZ" && order.currency !== CurrencyCode.BDT)
      || (provider === "STRIPE" && order.currency !== CurrencyCode.USD)) {
      return error("The selected payment provider does not support this order currency.", 400);
    }

    let attempt = await prisma.paymentAttempt.findUnique({ where: { idempotencyKey } });
    if (attempt && (attempt.orderId !== order.id || attempt.provider !== provider
      || attempt.amountMinor !== order.totalMinor || attempt.currency !== order.currency)) {
      return error("This idempotency key was already used for a different payment.", 409);
    }

    if (!attempt) {
      const activeAttempt = await prisma.paymentAttempt.findFirst({
        where: { orderId: order.id, status: PaymentAttemptStatus.PENDING },
        select: { idempotencyKey: true },
      });
      if (activeAttempt) return error("Another payment attempt is already active for this order.", 409);
    }

    if (attempt?.status === PaymentAttemptStatus.PENDING) {
      if (provider === PaymentProvider.SSLCOMMERZ && attempt.providerRedirectUrl) {
        return NextResponse.json({ data: { provider, redirectUrl: attempt.providerRedirectUrl } }, {
          headers: { "Cache-Control": "no-store" },
        });
      }
      if (provider === PaymentProvider.STRIPE && attempt.providerSessionId) {
        const session = await createProviderSession({
          provider,
          order,
          merchantReference: attempt.merchantReference,
          idempotencyKey,
        });
        return NextResponse.json({ data: {
          provider,
          clientSecret: session.clientSecret,
        } }, { headers: { "Cache-Control": "no-store" } });
      }
    }
    if (attempt && attempt.status !== PaymentAttemptStatus.CREATED) {
      return error("This payment attempt cannot be reused. Start a new attempt with a new idempotency key.", 409);
    }

    if (!attempt) {
      attempt = await prisma.paymentAttempt.create({
        data: {
          orderId: order.id,
          provider,
          status: PaymentAttemptStatus.CREATED,
          amountMinor: order.totalMinor,
          currency: order.currency,
          merchantReference: newMerchantReference(),
          idempotencyKey,
        },
      });
    }

    const paymentAttempt = attempt;
    const claim = await prisma.paymentAttempt.updateMany({
      where: { id: paymentAttempt.id, status: PaymentAttemptStatus.CREATED },
      data: {
        status: PaymentAttemptStatus.PENDING,
        // Start the expiry clock before contacting the provider. If the request
        // times out after the provider creates a session, reconciliation can
        // still query SSLCommerz by the stable merchant reference.
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });
    if (claim.count !== 1) return error("This payment attempt is already being initialized.", 409);

    const session = await createProviderSession({
      provider,
      order,
      merchantReference: paymentAttempt.merchantReference,
      idempotencyKey,
    });

    await prisma.$transaction(async (tx) => {
      // A provider notification can arrive immediately after the provider
      // creates the session, before this request persists the session ID.
      // Never overwrite a webhook/reconciliation result that already settled
      // the attempt while the provider call was in flight.
      const finalized = await tx.paymentAttempt.updateMany({
        where: {
          id: paymentAttempt.id,
          status: PaymentAttemptStatus.PENDING,
          providerTransactionId: null,
        },
        data: {
          providerSessionId: session.providerSessionId,
          providerRedirectUrl: session.redirectUrl || null,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
      if (finalized.count === 1) {
        const orderChanged = await tx.order.updateMany({
          where: {
            id: order.id,
            paymentStatus: { in: ["UNPAID", "PENDING", "FAILED"] },
          },
          data: { paymentStatus: "PENDING" },
        });
        if (orderChanged.count !== 1) {
          throw new Error("Order changed during payment initialization.");
        }
        await writeAuditLog(request, {
          action: "payment.initialized",
          entityType: "payment_attempt",
          entityId: paymentAttempt.id,
          metadata: {
            orderId: order.id,
            provider,
            currency: order.currency,
            amountMinor: order.totalMinor.toString(),
          },
        }, tx);
        return;
      }

      const current = await tx.paymentAttempt.findUnique({
        where: { id: paymentAttempt.id },
        select: { status: true, providerTransactionId: true },
      });
      if (current?.status !== PaymentAttemptStatus.SUCCEEDED || !current.providerTransactionId) {
        throw new Error("Payment attempt changed during provider initialization.");
      }
      // The verified webhook already recorded payment success and its audit
      // event. Leave that terminal state untouched.
    });

    return NextResponse.json({ data: {
      provider,
      redirectUrl: session.redirectUrl || undefined,
      clientSecret: session.clientSecret,
    } }, { headers: { "Cache-Control": "no-store" } });
  } catch (cause) {
    const retryKey = request.headers.get("idempotency-key")?.trim();
    if (retryKey) {
      // Stripe honors the same idempotency key for PaymentIntent creation, so
      // a retry can safely recover the original response. SSLCommerz has no
      // confirmed idempotency contract: preserve its pending reservation and
      // let reconciliation query the stable merchant reference instead of
      // risking a second hosted checkout session.
      await prisma.paymentAttempt.updateMany({
        where: {
          idempotencyKey: retryKey,
          provider: PaymentProvider.STRIPE,
          status: PaymentAttemptStatus.PENDING,
          providerSessionId: null,
        },
        data: { status: PaymentAttemptStatus.CREATED },
      }).catch(() => undefined);
    }
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === "P2002") {
      return error("This payment request is already being processed. Retry with the same idempotency key.", 409);
    }
    return error("Payment initialization is temporarily unavailable. Retry with the same idempotency key.", 503);
  }
}
