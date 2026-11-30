import { OrderStatus, UserRole } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { prisma } from "@/app/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ORDER_ROLES = [UserRole.ADMIN, UserRole.OPERATIONS, UserRole.SUPPORT];
const VALID_STATUSES = new Set<string>(Object.values(OrderStatus));

export async function GET(request: NextRequest) {
  const auth = await requireAdminRole(request, ORDER_ROLES);
  if (auth.response) return auth.response;

  const params = request.nextUrl.searchParams;
  const rawStatus = params.get("status");
  const query = params.get("q")?.trim() ?? "";
  const cursor = params.get("cursor");
  const rawLimit = params.get("limit") ?? "25";
  const limit = Number(rawLimit);

  if ((rawStatus && !VALID_STATUSES.has(rawStatus))
    || query.length > 120
    || !Number.isInteger(limit) || limit < 1 || limit > 50
    || (cursor !== null && (cursor.length < 1 || cursor.length > 64))) {
    return NextResponse.json({ error: "Invalid order filters." }, { status: 400 });
  }

  try {
    if (cursor) {
      const cursorOrder = await prisma.order.findUnique({ where: { id: cursor }, select: { id: true } });
      if (!cursorOrder) return NextResponse.json({ error: "Invalid order cursor." }, { status: 400 });
    }

    const orders = await prisma.order.findMany({
      where: {
        ...(rawStatus ? { status: rawStatus as OrderStatus } : {}),
        ...(query ? {
          OR: [
            { id: { contains: query, mode: "insensitive" } },
            { customerName: { contains: query, mode: "insensitive" } },
            { customerEmail: { contains: query, mode: "insensitive" } },
            { customerPhone: { contains: query, mode: "insensitive" } },
          ],
        } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        currency: true,
        status: true,
        paymentStatus: true,
        subtotalMinor: true,
        shippingMinor: true,
        discountMinor: true,
        totalMinor: true,
        shippingAddress1: true,
        shippingAddress2: true,
        shippingCity: true,
        shippingRegion: true,
        shippingPostalCode: true,
        shippingCountry: true,
        customerNote: true,
        createdAt: true,
        updatedAt: true,
        items: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            productId: true,
            productSlug: true,
            productName: true,
            variantSku: true,
            quantity: true,
            unitPriceMinor: true,
            lineTotalMinor: true,
          },
        },
      },
    });

    const hasMore = orders.length > limit;
    const page = hasMore ? orders.slice(0, limit) : orders;
    return NextResponse.json({
      data: page.map((order) => ({
        ...order,
        subtotalMinor: order.subtotalMinor.toString(),
        shippingMinor: order.shippingMinor.toString(),
        discountMinor: order.discountMinor.toString(),
        totalMinor: order.totalMinor.toString(),
        items: order.items.map((item) => ({
          ...item,
          unitPriceMinor: item.unitPriceMinor.toString(),
          lineTotalMinor: item.lineTotalMinor.toString(),
        })),
      })),
      page: {
        limit,
        hasMore,
        nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Orders are temporarily unavailable." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
