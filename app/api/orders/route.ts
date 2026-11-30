import { NextRequest, NextResponse } from "next/server";
import { CurrencyCode, InventoryPolicy, Prisma } from "@prisma/client";
import { prisma } from "@/app/lib/prisma";
import { requireSameOrigin } from "@/app/lib/request-security";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ITEMS = 20;
const MAX_QUANTITY = 99;
const MAX_BIGINT = 9_223_372_036_854_775_807n;

type CheckoutItem = { productId: string; quantity: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned && cleaned.length <= max ? cleaned : null;
}

function parseItems(value: unknown): CheckoutItem[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ITEMS) return null;
  const items: CheckoutItem[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.productId !== "string" ||
        entry.productId.length < 1 || entry.productId.length > 128 ||
        !Number.isInteger(entry.quantity) || (entry.quantity as number) < 1 ||
        (entry.quantity as number) > MAX_QUANTITY || seen.has(entry.productId)) return null;
    seen.add(entry.productId);
    items.push({ productId: entry.productId, quantity: entry.quantity as number });
  }
  return items;
}

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
    return NextResponse.json({ error: "A valid Idempotency-Key header is required." }, { status: 400 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!isRecord(body)) return NextResponse.json({ error: "Invalid request body." }, { status: 400 });

  const customerName = cleanText(body.customerName, 120);
  const customerEmail = cleanText(body.customerEmail, 254)?.toLowerCase() ?? null;
  const customerPhone = cleanText(body.customerPhone, 40);
  const currency = body.currency;
  const shippingAddress1 = cleanText(body.shippingAddress1, 200);
  const shippingAddress2 = body.shippingAddress2 === undefined || body.shippingAddress2 === null
    ? null : cleanText(body.shippingAddress2, 200);
  const shippingCity = cleanText(body.shippingCity, 100);
  const shippingRegion = body.shippingRegion === undefined || body.shippingRegion === null
    ? null : cleanText(body.shippingRegion, 100);
  const shippingPostalCode = body.shippingPostalCode === undefined || body.shippingPostalCode === null
    ? null : cleanText(body.shippingPostalCode, 32);
  const shippingCountry = cleanText(body.shippingCountry, 100);
  const customerNote = body.customerNote === undefined || body.customerNote === null
    ? null : cleanText(body.customerNote, 1000);
  const items = parseItems(body.items);

  if (!customerName || !customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail) ||
      !customerPhone || (currency !== CurrencyCode.BDT && currency !== CurrencyCode.USD) ||
      !shippingAddress1 || !shippingAddress2 && body.shippingAddress2 != null ||
      !shippingCity || !shippingRegion && body.shippingRegion != null ||
      !shippingPostalCode && body.shippingPostalCode != null ||
      !shippingCountry || !customerNote && body.customerNote != null || !items) {
    return NextResponse.json({ error: "Please provide valid contact, shipping, currency and item details." }, { status: 400 });
  }

  try {
    const order = await prisma.$transaction(async (tx) => {
      const previous = await tx.order.findUnique({
        where: { idempotencyKey },
        select: { id: true, status: true, paymentStatus: true, currency: true, totalMinor: true, createdAt: true },
      });
      if (previous) return { order: previous, replayed: true };

      const products = await tx.product.findMany({
        where: { id: { in: items.map((item) => item.productId) }, status: "PUBLISHED" },
        select: {
          id: true, slug: true, name: true, inventoryPolicy: true,
          prices: { where: { currency }, select: { amount: true } },
        },
      });
      if (products.length !== items.length) throw new CheckoutError("One or more products are unavailable.");
      const productById = new Map(products.map((product) => [product.id, product]));
      const snapshots = items.map((item) => {
        const product = productById.get(item.productId)!;
        const price = product.prices[0]?.amount;
        if (price === undefined || price < 0n) throw new CheckoutError("A product has no price in the selected currency.");
        const lineTotal = price * BigInt(item.quantity);
        if (lineTotal > MAX_BIGINT) throw new CheckoutError("Order total exceeds the supported limit.");
        return { ...item, product, unitPrice: price, lineTotal };
      });
      const subtotal = snapshots.reduce((sum, item) => sum + item.lineTotal, 0n);
      if (subtotal > MAX_BIGINT) throw new CheckoutError("Order total exceeds the supported limit.");

      for (const item of snapshots) {
        if (item.product.inventoryPolicy !== InventoryPolicy.TRACK_QUANTITY) continue;
        // Atomic compare-and-increment prevents two concurrent checkouts from
        // reserving the same remaining units.
        const reserved = await tx.$executeRaw`UPDATE "InventoryRecord"
          SET "quantityHeld" = "quantityHeld" + ${item.quantity}, "updatedAt" = CURRENT_TIMESTAMP
          WHERE "productId" = ${item.product.id}
            AND "quantityOnHand" - "quantityHeld" >= ${item.quantity}`;
        if (reserved !== 1) throw new CheckoutError("Insufficient stock for one or more products.");
      }

      const created = await tx.order.create({
        data: {
          idempotencyKey, customerName, customerEmail, customerPhone, currency,
          subtotalMinor: subtotal, shippingMinor: 0n, discountMinor: 0n, totalMinor: subtotal,
          shippingAddress1, shippingAddress2, shippingCity, shippingRegion,
          shippingPostalCode, shippingCountry, customerNote,
          items: { create: snapshots.map((item) => ({
            productId: item.product.id, productSlug: item.product.slug,
            productName: item.product.name, quantity: item.quantity,
            unitPriceMinor: item.unitPrice, lineTotalMinor: item.lineTotal,
          })) },
        },
        select: { id: true, status: true, paymentStatus: true, currency: true, totalMinor: true, createdAt: true },
      });
      await writeAuditLog(request, {
        action: "order.created",
        entityType: "order",
        entityId: created.id,
        metadata: { currency, itemCount: snapshots.length, totalMinor: subtotal.toString() },
      }, tx);
      return { order: created, replayed: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return NextResponse.json({
      data: { ...order.order, totalMinor: order.order.totalMinor.toString() },
      replayed: order.replayed,
    }, { status: order.replayed ? 200 : 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof CheckoutError) {
      return NextResponse.json({ error: error.message }, { status: 409, headers: { "Cache-Control": "no-store" } });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.order.findUnique({
        where: { idempotencyKey },
        select: { id: true, status: true, paymentStatus: true, currency: true, totalMinor: true, createdAt: true },
      });
      if (existing) return NextResponse.json({
        data: { ...existing, totalMinor: existing.totalMinor.toString() }, replayed: true,
      }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return NextResponse.json({ error: "Checkout is busy. Please retry with the same Idempotency-Key." }, {
        status: 409, headers: { "Cache-Control": "no-store", "Retry-After": "1" },
      });
    }
    throw error;
  }
}

class CheckoutError extends Error {
  constructor(message: string) { super(message); this.name = "CheckoutError"; }
}
