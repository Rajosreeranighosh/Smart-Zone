import { NextRequest, NextResponse } from "next/server";
import { readBoundedBody } from "@/app/lib/request-body";
import { ProductStatus, UserRole } from "@prisma/client";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { prisma } from "@/app/lib/prisma";
import { requireSameOrigin } from "@/app/lib/request-security";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";
const CATALOG_ROLES = [UserRole.ADMIN, UserRole.CATALOG_MANAGER];

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: RouteContext) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const auth = await requireAdminRole(request, CATALOG_ROLES);
  if (auth.response) return auth.response;

  const { id } = await context.params;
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
  const data: { name?: string; description?: string; category?: string; status?: ProductStatus } = {};
  if ("name" in input) {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 160)
      return NextResponse.json({ error: "Invalid product name." }, { status: 400 });
    data.name = input.name.trim();
  }
  if ("description" in input) {
    if (typeof input.description !== "string" || input.description.trim().length > 10000)
      return NextResponse.json({ error: "Invalid description." }, { status: 400 });
    data.description = input.description.trim();
  }
  if ("category" in input) {
    if (typeof input.category !== "string" || !input.category.trim() || input.category.trim().length > 80)
      return NextResponse.json({ error: "Invalid category." }, { status: 400 });
    data.category = input.category.trim();
  }
  if ("status" in input) {
    if (input.status !== "DRAFT" && input.status !== "PUBLISHED" && input.status !== "ARCHIVED")
      return NextResponse.json({ error: "Invalid product status." }, { status: 400 });
    data.status = input.status;
  }
  if (Object.keys(data).length === 0)
    return NextResponse.json({ error: "No supported product fields supplied." }, { status: 400 });

  const product = await prisma.$transaction(async (tx) => {
    const updated = await tx.product.updateMany({ where: { id }, data });
    if (updated.count === 0) return null;
    const current = await tx.product.findUnique({
      where: { id }, select: { id: true, slug: true, name: true, category: true, status: true, updatedAt: true },
    });
    await writeAuditLog(request, {
      actorId: auth.session!.user.id,
      action: "product.updated",
      entityType: "product",
      entityId: id,
      metadata: { changedFields: Object.keys(data) },
    }, tx);
    return current;
  });
  if (!product) return NextResponse.json({ error: "Product not found." }, { status: 404 });
  return NextResponse.json({ data: product }, { headers: { "Cache-Control": "no-store" } });
}
