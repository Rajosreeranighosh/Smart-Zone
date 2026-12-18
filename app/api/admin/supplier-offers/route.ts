import { NextRequest, NextResponse } from "next/server";
import { readBoundedBody } from "@/app/lib/request-body";
import { CurrencyCode, UserRole } from "@prisma/client";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { prisma } from "@/app/lib/prisma";
import { requireSameOrigin } from "@/app/lib/request-security";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";
const SOURCING_ROLES = [UserRole.ADMIN, UserRole.CATALOG_MANAGER];

export async function GET(request: NextRequest) {
  const auth = await requireAdminRole(request, SOURCING_ROLES);
  if (auth.response) return auth.response;
  const productId = request.nextUrl.searchParams.get("productId") || undefined;
  const supplierId = request.nextUrl.searchParams.get("supplierId") || undefined;
  if (productId && productId.length > 128 || supplierId && supplierId.length > 128)
    return NextResponse.json({ error: "Invalid filter." }, { status: 400 });
  const offers = await prisma.supplierOffer.findMany({
    where: { ...(productId ? { productId } : {}), ...(supplierId ? { supplierId } : {}) },
    orderBy: { updatedAt: "desc" },
    take: 200,
    select: {
      id: true, productId: true, supplierId: true, supplierSku: true,
      unitCostMinor: true, currency: true, estimatedLeadTimeDays: true,
      lastVerifiedAt: true, updatedAt: true,
      product: { select: { name: true, slug: true } },
      supplier: { select: { name: true, isActive: true } },
    },
  });
  return NextResponse.json({
    data: offers.map((offer) => ({ ...offer, unitCostMinor: offer.unitCostMinor.toString() })),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const auth = await requireAdminRole(request, SOURCING_ROLES);
  if (auth.response) return auth.response;

  const rawBody = await readBoundedBody(request, 16000);
  if (rawBody === null) return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(rawBody); } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });

  const input = body as Record<string, unknown>;
  const productId = typeof input.productId === "string" ? input.productId.trim() : "";
  const supplierId = typeof input.supplierId === "string" ? input.supplierId.trim() : "";
  const supplierSku = typeof input.supplierSku === "string" ? input.supplierSku.trim() : "";
  const rawCost = input.unitCostMinor;
  const currency = input.currency;
  const lead = input.estimatedLeadTimeDays;
  const costString = typeof rawCost === "string" ? rawCost : typeof rawCost === "number" && Number.isSafeInteger(rawCost) ? String(rawCost) : "";
  if (!productId || productId.length > 128 || !supplierId || supplierId.length > 128 ||
      !supplierSku || supplierSku.length > 120 || !/^(0|[1-9][0-9]{0,17})$/.test(costString) ||
      (currency !== CurrencyCode.BDT && currency !== CurrencyCode.USD) ||
      !(lead === undefined || lead === null || (Number.isInteger(lead) && (lead as number) >= 0 && (lead as number) <= 3650))) {
    return NextResponse.json({ error: "Provide valid productId, supplierId, supplierSku, non-negative integer unitCostMinor, currency and optional lead time." }, { status: 400 });
  }

  try {
    const offer = await prisma.$transaction(async (tx) => {
      const [product, supplier] = await Promise.all([
        tx.product.findUnique({ where: { id: productId }, select: { id: true } }),
        tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true, isActive: true } }),
      ]);
      if (!product || !supplier || !supplier.isActive) return null;
      const created = await tx.supplierOffer.create({
        data: {
          productId, supplierId, supplierSku, unitCostMinor: BigInt(costString),
          currency, estimatedLeadTimeDays: lead === undefined ? null : lead as number | null,
        },
        select: { id: true, productId: true, supplierId: true, supplierSku: true, unitCostMinor: true, currency: true, estimatedLeadTimeDays: true, createdAt: true },
      });
      await writeAuditLog(request, {
        actorId: auth.session!.user.id, action: "supplier_offer.created",
        entityType: "supplier_offer", entityId: created.id,
        metadata: { productId, supplierId, currency },
      }, tx);
      return created;
    });
    if (!offer) return NextResponse.json({ error: "Product or active supplier not found." }, { status: 404 });
    return NextResponse.json({ data: { ...offer, unitCostMinor: offer.unitCostMinor.toString() } }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002")
      return NextResponse.json({ error: "This supplier SKU already exists for that supplier." }, { status: 409 });
    throw error;
  }
}
