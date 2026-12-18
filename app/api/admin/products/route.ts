import { NextRequest, NextResponse } from "next/server";
import { readBoundedBody } from "@/app/lib/request-body";
import { ProductStatus, UserRole } from "@prisma/client";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { prisma } from "@/app/lib/prisma";
import { requireSameOrigin } from "@/app/lib/request-security";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";
const CATALOG_ROLES = [UserRole.ADMIN, UserRole.CATALOG_MANAGER];

export async function GET(request: NextRequest) {
  const auth = await requireAdminRole(request, CATALOG_ROLES);
  if (auth.response) return auth.response;

  const products = await prisma.product.findMany({
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: {
      id: true, slug: true, name: true, description: true, category: true,
      status: true, inventoryPolicy: true, createdAt: true, updatedAt: true,
      prices: { select: { currency: true, amount: true } },
      images: { orderBy: { position: "asc" }, select: { id: true, url: true, altText: true, position: true } },
      variants: { select: { id: true, sku: true, name: true, attributes: true, isActive: true } },
    },
  });
  return NextResponse.json({
    data: products.map((product) => ({
      ...product,
      prices: product.prices.map((price) => ({ currency: price.currency, amountMinor: price.amount.toString() })),
    })),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const auth = await requireAdminRole(request, CATALOG_ROLES);
  if (auth.response) return auth.response;

  const rawBody = await readBoundedBody(request, 64000);
  if (rawBody === null) return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(rawBody); } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const category = typeof input.category === "string" ? input.category.trim() : "";
  const slugInput = typeof input.slug === "string" ? input.slug.trim().toLowerCase() : name.toLowerCase();
  const slug = slugInput.normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const amount = input.amountMinor;
  const currency = input.currency;

  if (!name || name.length > 160 || !description || description.length > 10000 ||
      !category || category.length > 80 || !slug || slug.length > 180 ||
      !Number.isSafeInteger(amount) || (amount as number) < 0 ||
      (currency !== "BDT" && currency !== "USD")) {
    return NextResponse.json({
      error: "Provide a valid name, description, category, slug, non-negative integer amountMinor, and BDT or USD currency.",
    }, { status: 400 });
  }

  try {
    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          name, description, category, slug, status: ProductStatus.DRAFT,
          prices: { create: { currency, amount: BigInt(amount as number) } },
          inventory: { create: { quantityOnHand: 0, quantityHeld: 0 } },
        },
        select: { id: true, slug: true, name: true, status: true, createdAt: true },
      });
      await writeAuditLog(request, {
        actorId: auth.session!.user.id,
        action: "product.created",
        entityType: "product",
        entityId: created.id,
        metadata: { slug: created.slug, category },
      }, tx);
      return created;
    });
    return NextResponse.json({ data: product }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "A product with this slug already exists." }, { status: 409 });
    }
    throw error;
  }
}
