import { NextRequest, NextResponse } from "next/server";
import { readBoundedBody } from "@/app/lib/request-body";
import { UserRole } from "@prisma/client";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { prisma } from "@/app/lib/prisma";
import { requireSameOrigin } from "@/app/lib/request-security";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";
const SUPPLIER_ROLES = [UserRole.ADMIN, UserRole.CATALOG_MANAGER];
type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: RouteContext) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const auth = await requireAdminRole(request, SUPPLIER_ROLES);
  if (auth.response) return auth.response;
  const { id } = await context.params;

  const rawBody = await readBoundedBody(request, 16000);
  if (rawBody === null) return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(rawBody); } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });

  const input = body as Record<string, unknown>;
  const data: { name?: string; contactEmail?: string | null; website?: string | null; isActive?: boolean } = {};
  if ("name" in input) {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 160)
      return NextResponse.json({ error: "Invalid supplier name." }, { status: 400 });
    data.name = input.name.trim();
  }
  if ("contactEmail" in input) {
    if (input.contactEmail !== null && (typeof input.contactEmail !== "string" ||
        input.contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.contactEmail)))
      return NextResponse.json({ error: "Invalid contact email." }, { status: 400 });
    data.contactEmail = typeof input.contactEmail === "string" ? input.contactEmail.trim().toLowerCase() || null : null;
  }
  if ("website" in input) {
    if (input.website !== null && (typeof input.website !== "string" || input.website.length > 2048))
      return NextResponse.json({ error: "Invalid website." }, { status: 400 });
    if (typeof input.website === "string" && input.website.trim()) {
      try { if (!["http:", "https:"].includes(new URL(input.website).protocol)) throw new Error(); }
      catch { return NextResponse.json({ error: "Website must use HTTP or HTTPS." }, { status: 400 }); }
    }
    data.website = typeof input.website === "string" ? input.website.trim() || null : null;
  }
  if ("isActive" in input) {
    if (typeof input.isActive !== "boolean")
      return NextResponse.json({ error: "isActive must be boolean." }, { status: 400 });
    data.isActive = input.isActive;
  }
  if (Object.keys(data).length === 0)
    return NextResponse.json({ error: "No supported supplier fields supplied." }, { status: 400 });

  const supplier = await prisma.$transaction(async (tx) => {
    const result = await tx.supplier.updateMany({ where: { id }, data });
    if (!result.count) return null;
    const updated = await tx.supplier.findUnique({
      where: { id }, select: { id: true, name: true, contactEmail: true, website: true, isActive: true, updatedAt: true },
    });
    await writeAuditLog(request, {
      actorId: auth.session!.user.id, action: "supplier.updated",
      entityType: "supplier", entityId: id,
      metadata: { changedFields: Object.keys(data) },
    }, tx);
    return updated;
  });
  if (!supplier) return NextResponse.json({ error: "Supplier not found." }, { status: 404 });
  return NextResponse.json({ data: supplier }, { headers: { "Cache-Control": "no-store" } });
}
