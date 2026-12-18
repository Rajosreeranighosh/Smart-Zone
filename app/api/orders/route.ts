import { CurrencyCode, Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/app/lib/prisma";
import { writeAuditLog } from "@/app/lib/audit-log";
import { readBoundedBody } from "@/app/lib/request-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CheckoutItem = { productId: string; quantity: number };
type CheckoutBody = {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  currency: CurrencyCode;
  shippingAddress1: string;
  shippingAddress2?: string;
  shippingCity: string;
  shippingRegion?: string;
  shippingPostalCode?: string;
  shippingCountry: string;
  customerNote?: string;
  items: CheckoutItem[];
};

const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;

function responseError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

function sameReplay(order: {
  customerName: string; customerEmail: string; customerPhone: string; currency: CurrencyCode;
  shippingAddress1: string; shippingAddress2: string | null; shippingCity: string;
  shippingRegion: string | null; shippingPostalCode: string | null; shippingCountry: string;
  customerNote: string | null; items: { productId: string; quantity: number }[];
}, body: CheckoutBody) {
  const expected = [...body.items].sort((a, b) => a.productId.localeCompare(b.productId));
  const actual = [...order.items].sort((a, b) => a.productId.localeCompare(b.productId));
  return order.customerName === body.customerName.trim()
    && order.customerEmail === body.customerEmail.trim().toLowerCase()
    && order.customerPhone === body.customerPhone.trim()
    && order.currency === body.currency
    && order.shippingAddress1 === body.shippingAddress1.trim()
    && order.shippingAddress2 === (body.shippingAddress2?.trim() || null)
    && order.shippingCity === body.shippingCity.trim()
    && order.shippingRegion === (body.shippingRegion?.trim() || null)
    && order.shippingPostalCode === (body.shippingPostalCode?.trim() || null)
    && order.shippingCountry === body.shippingCountry.trim()
    && order.customerNote === (body.customerNote?.trim() || null)
    && actual.length === expected.length
    && actual.every((item, index) => item.productId === expected[index].productId && item.quantity === expected[index].quantity);
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== request.nextUrl.origin) return responseError("Invalid request origin.", 403);

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    return responseError("A valid Idempotency-Key header is required.", 400);
  }

  const rawBody = await readBoundedBody(request, 32_000);
  if (rawBody === null) return responseError("Request body is too large.", 413);
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return responseError("Request body must be valid JSON.", 400);
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return responseError("Request body must be a JSON object.", 400);
  }
  const body = payload as CheckoutBody;

  if (!text(body.customerName, 120)
    || !text(body.customerEmail, 254)
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.customerEmail.trim())
    || !text(body.customerPhone, 32)
    || !text(body.shippingAddress1, 200)
    || (body.shippingAddress2 !== undefined && (typeof body.shippingAddress2 !== "string" || body.shippingAddress2.length > 200))
    || !text(body.shippingCity, 100)
    || (body.shippingRegion !== undefined && (typeof body.shippingRegion !== "string" || body.shippingRegion.length > 100))
    || (body.shippingPostalCode !== undefined && (typeof body.shippingPostalCode !== "string" || body.shippingPostalCode.length > 24))
    || !text(body.shippingCountry, 100)
    || (body.customerNote !== undefined && (typeof body.customerNote !== "string" || body.customerNote.length > 1000))
    || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50
    || !["BDT", "USD"].includes(body.currency)) {
    return responseError("Please provide valid customer, delivery, currency and item details.", 400);
  }

  const quantities = new Map<string, number>();
  for (const item of body.items) {
    if (!item || !text(item.productId, 128) || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
      return responseError("Each item must have a valid product and quantity (1–99).", 400);
    }
    const total = (quantities.get(item.productId) ?? 0) + item.quantity;
    if (total > 99) return responseError("Maximum quantity per product is 99.", 400);
    quantities.set(item.productId, total);
  }

  const normalized: CheckoutBody = {
    ...body,
    customerName: body.customerName.trim(),
    customerEmail: body.customerEmail.trim().toLowerCase(),
    customerPhone: body.customerPhone.trim(),
    shippingAddress1: body.shippingAddress1.trim(),
    shippingAddress2: body.shippingAddress2?.trim() || undefined,
    shippingCity: body.shippingCity.trim(),
    shippingRegion: body.shippingRegion?.trim() || undefined,
    shippingPostalCode: body.shippingPostalCode?.trim() || undefined,
    shippingCountry: body.shippingCountry.trim(),
    customerNote: body.customerNote?.trim() || undefined,
    items: [...quantities.entries()].map(([productId, quantity]) => ({ productId, quantity })),
  };

  try {
    const existing = await prisma.order.findUnique({
      where: { idempotencyKey },
      include: { items: { select: { productId: true, quantity: true } } },
    });
    if (existing) {
      if (!sameReplay(existing, normalized)) return responseError("This idempotency key was already used for a different checkout.", 409);
      return NextResponse.json({ data: {
        id: existing.id, status: existing.status, paymentStatus: existing.paymentStatus,
        currency: existing.currency, subtotalMinor: existing.subtotalMinor.toString(),
        shippingMinor: existing.shippingMinor.toString(), discountMinor: existing.discountMinor.toString(),
        totalMinor: existing.totalMinor.toString(),
      } }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }

    const created = await prisma.$transaction(async (tx) => {
      const products = await tx.product.findMany({
        where: { id: { in: normalized.items.map((item) => item.productId) }, status: "PUBLISHED" },
        select: {
          id: true, slug: true, name: true, inventoryPolicy: true,
          prices: { where: { currency: normalized.currency }, select: { amount: true } },
          inventory: { select: { id: true, quantityOnHand: true, quantityHeld: true } },
        },
      });
      if (products.length !== normalized.items.length) throw new CheckoutError("One or more products are unavailable.", 409);

      let subtotal = 0n;
      const orderItems: Prisma.OrderItemCreateWithoutOrderInput[] = [];
      for (const item of normalized.items) {
        const product = products.find((candidate) => candidate.id === item.productId);
        const price = product?.prices[0]?.amount;
        if (!product || price === undefined || price <= 0n) throw new CheckoutError("A product is not available in the selected currency.", 409);
        if (product.inventoryPolicy === "TRACK_QUANTITY") {
          if (!product.inventory) throw new CheckoutError("A product is out of stock.", 409);
          const reserved = await tx.inventoryRecord.updateMany({
            where: {
              id: product.inventory.id,
              quantityOnHand: { gte: product.inventory.quantityHeld + item.quantity },
              quantityHeld: { lte: product.inventory.quantityOnHand - item.quantity },
            },
            data: { quantityHeld: { increment: item.quantity } },
          });
          if (reserved.count !== 1) throw new CheckoutError("Insufficient stock for one or more products.", 409);
        }
        const lineTotal = price * BigInt(item.quantity);
        subtotal += lineTotal;
        orderItems.push({
          product: { connect: { id: product.id } },
          productSlug: product.slug,
          productName: product.name,
          quantity: item.quantity,
          stockReserved: product.inventoryPolicy === "TRACK_QUANTITY",
          unitPriceMinor: price,
          lineTotalMinor: lineTotal,
        });
      }

      const createdOrder = await tx.order.create({
        data: {
          idempotencyKey,
          customerName: normalized.customerName,
          customerEmail: normalized.customerEmail,
          customerPhone: normalized.customerPhone,
          currency: normalized.currency,
          subtotalMinor: subtotal,
          shippingMinor: 0n,
          discountMinor: 0n,
          totalMinor: subtotal,
          shippingAddress1: normalized.shippingAddress1,
          shippingAddress2: normalized.shippingAddress2,
          shippingCity: normalized.shippingCity,
          shippingRegion: normalized.shippingRegion,
          shippingPostalCode: normalized.shippingPostalCode,
          shippingCountry: normalized.shippingCountry,
          customerNote: normalized.customerNote,
          items: { create: orderItems },
        },
        include: { items: true },
      });
      await writeAuditLog(request, {
        action: "order.created",
        entityType: "order",
        entityId: createdOrder.id,
        metadata: {
          status: createdOrder.status,
          paymentStatus: createdOrder.paymentStatus,
          currency: createdOrder.currency,
          totalMinor: createdOrder.totalMinor.toString(),
          itemCount: createdOrder.items.length,
        },
      }, tx);
      return createdOrder;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return NextResponse.json({ data: {
      id: created.id, status: created.status, paymentStatus: created.paymentStatus,
      currency: created.currency, subtotalMinor: created.subtotalMinor.toString(),
      shippingMinor: created.shippingMinor.toString(), discountMinor: created.discountMinor.toString(),
      totalMinor: created.totalMinor.toString(),
    } }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof CheckoutError) return responseError(error.message, error.status);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const replay = await prisma.order.findUnique({
        where: { idempotencyKey },
        include: { items: { select: { productId: true, quantity: true } } },
      }).catch(() => null);
      if (replay && sameReplay(replay, normalized)) {
        return NextResponse.json({ data: {
          id: replay.id, status: replay.status, paymentStatus: replay.paymentStatus,
          currency: replay.currency, subtotalMinor: replay.subtotalMinor.toString(),
          shippingMinor: replay.shippingMinor.toString(), discountMinor: replay.discountMinor.toString(),
          totalMinor: replay.totalMinor.toString(),
        } }, { status: 200, headers: { "Cache-Control": "no-store" } });
      }
      if (replay) return responseError("This idempotency key was already used for a different checkout.", 409);
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return responseError("Checkout is busy. Please retry with the same idempotency key.", 409);
    }
    return responseError("Checkout is temporarily unavailable. Please retry with the same idempotency key.", 503);
  }
}

class CheckoutError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "CheckoutError";
  }
}
