import { NextRequest, NextResponse } from "next/server";
import { readBoundedBody } from "@/app/lib/request-body";
import { OrderStatus, PaymentStatus, Prisma, UserRole } from "@prisma/client";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { writeAuditLog } from "@/app/lib/audit-log";
import { prisma } from "@/app/lib/prisma";
import { requireSameOrigin } from "@/app/lib/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VIEW_ROLES = [UserRole.ADMIN, UserRole.OPERATIONS, UserRole.SUPPORT];
const CHANGE_ROLES = [UserRole.ADMIN, UserRole.OPERATIONS];
const transitions: Record<OrderStatus, OrderStatus[]> = {
  PENDING: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  CONFIRMED: [OrderStatus.PROCESSING, OrderStatus.CANCELLED],
  PROCESSING: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  SHIPPED: [OrderStatus.DELIVERED],
  DELIVERED: [],
  CANCELLED: [],
};

type Context = { params: Promise<{ id: string }> };
class InventoryReleaseError extends Error {}

export async function GET(request: NextRequest, context: Context) {
  const auth = await requireAdminRole(request, VIEW_ROLES);
  if (auth.response) return auth.response;
  const { id } = await context.params;
  if (!id || id.length > 64) return NextResponse.json({ error: "Invalid order ID." }, { status: 400 });
  try {
    const order = await prisma.order.findUnique({
      where: { id },
      select: {
        id: true, customerName: true, customerEmail: true, customerPhone: true,
        currency: true, status: true, paymentStatus: true,
        subtotalMinor: true, shippingMinor: true, discountMinor: true, totalMinor: true,
        shippingAddress1: true, shippingAddress2: true, shippingCity: true,
        shippingRegion: true, shippingPostalCode: true, shippingCountry: true,
        customerNote: true, createdAt: true, updatedAt: true,
        items: { orderBy: { createdAt: "asc" }, select: {
          id: true, productId: true, productSlug: true, productName: true,
          variantSku: true, quantity: true, stockReserved: true,
          unitPriceMinor: true, lineTotalMinor: true,
        } },
      },
    });
    if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
    const auditHistory = await prisma.auditLog.findMany({
      where: { entityType: "order", entityId: id },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, action: true, metadata: true, createdAt: true, actor: { select: { name: true, role: true } } },
    });
    return NextResponse.json({ data: {
      ...order,
      auditHistory,
      subtotalMinor: order.subtotalMinor.toString(),
      shippingMinor: order.shippingMinor.toString(),
      discountMinor: order.discountMinor.toString(),
      totalMinor: order.totalMinor.toString(),
      items: order.items.map(item => ({
        ...item, unitPriceMinor: item.unitPriceMinor.toString(),
        lineTotalMinor: item.lineTotalMinor.toString(),
      })),
    } }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Order details are temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PATCH(request: NextRequest, context: Context) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const auth = await requireAdminRole(request, CHANGE_ROLES);
  if (auth.response) return auth.response;
  const { id } = await context.params;
  if (!id || id.length > 64) return NextResponse.json({ error: "Invalid order ID." }, { status: 400 });

  const rawBody = await readBoundedBody(request, 16000);
  if (rawBody === null) return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  let payload: unknown;
  try { payload = JSON.parse(rawBody); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return NextResponse.json({ error: "Request body must be a JSON object." }, { status: 400 });
  }
  const body = payload as { status?: unknown; reason?: unknown };
  if (typeof body.status !== "string" || !Object.values(OrderStatus).includes(body.status as OrderStatus)
    || (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.trim().length > 300))) {
    return NextResponse.json({ error: "Invalid order status or reason." }, { status: 400 });
  }
  const target = body.status as OrderStatus;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";

  try {
    const updated = await prisma.$transaction(async tx => {
      const order = await tx.order.findUnique({
        where: { id },
        select: { id: true, status: true, paymentStatus: true, items: {
          select: { id: true, productId: true, quantity: true, stockReserved: true },
        } },
      });
      if (!order) return { kind: "not-found" as const };
      if (!transitions[order.status].includes(target)) return { kind: "invalid-transition" as const, current: order.status };
      if (target === OrderStatus.CANCELLED && order.items.some(item => item.stockReserved === null)) return { kind: "reservation-review" as const };
      if (target === OrderStatus.CANCELLED && order.paymentStatus !== PaymentStatus.UNPAID && order.paymentStatus !== PaymentStatus.FAILED) {
        return { kind: "payment-review" as const };
      }

      const changed = await tx.order.updateMany({
        where: { id, status: order.status },
        data: { status: target },
      });
      if (changed.count !== 1) return { kind: "conflict" as const };

      let releasedItems = 0;
      if (target === OrderStatus.CANCELLED) {
        for (const item of order.items) {
          if (!item.stockReserved) continue;
          const released = await tx.inventoryRecord.updateMany({
            where: { productId: item.productId, quantityHeld: { gte: item.quantity } },
            data: { quantityHeld: { decrement: item.quantity } },
          });
          if (released.count !== 1) throw new InventoryReleaseError("Reserved inventory could not be safely released.");
          releasedItems += 1;
        }
      }

      await writeAuditLog(request, {
        actorId: auth.session!.user.id,
        action: target === OrderStatus.CANCELLED ? "order.cancelled" : "order.status_changed",
        entityType: "order",
        entityId: id,
        metadata: {
          from: order.status,
          to: target,
          releasedReservationItems: releasedItems,
          ...(reason ? { reason } : {}),
        },
      }, tx);
      return { kind: "updated" as const, status: target, paymentStatus: order.paymentStatus };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    if (updated.kind === "not-found") return NextResponse.json({ error: "Order not found." }, { status: 404 });
    if (updated.kind === "invalid-transition") return NextResponse.json({ error: `Cannot move an order from ${updated.current} to ${target}.` }, { status: 409 });
    if (updated.kind === "reservation-review") return NextResponse.json({ error: "This order predates reservation tracking. Reconcile its inventory before cancelling it." }, { status: 409 });
    if (updated.kind === "payment-review") return NextResponse.json({ error: "Orders with pending or confirmed payments require payment-provider reconciliation before cancellation." }, { status: 409 });
    if (updated.kind === "conflict") return NextResponse.json({ error: "Order changed concurrently. Refresh and try again." }, { status: 409 });
    return NextResponse.json({ data: { id, status: updated.status, paymentStatus: updated.paymentStatus } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof InventoryReleaseError) return NextResponse.json({ error: "Inventory reservation mismatch; no order changes were saved. Contact an administrator." }, { status: 409 });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return NextResponse.json({ error: "Order changed concurrently. Refresh and try again." }, { status: 409 });
    }
    return NextResponse.json({ error: "Order could not be updated." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
