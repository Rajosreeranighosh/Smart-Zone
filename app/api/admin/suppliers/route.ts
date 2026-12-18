import { NextRequest, NextResponse } from "next/server";
import { readBoundedBody } from "@/app/lib/request-body";
import { UserRole } from "@prisma/client";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { prisma } from "@/app/lib/prisma";
import { requireSameOrigin } from "@/app/lib/request-security";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";
const SUPPLIER_ROLES = [UserRole.ADMIN, UserRole.CATALOG_MANAGER];

function validOptionalEmail(value: unknown): value is string | null | undefined {
  return value === undefined || value === null ||
    (typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
}
function validOptionalWebsite(value: unknown): value is string | null | undefined {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string" || value.length > 2048) return false;
  try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdminRole(request, SUPPLIER_ROLES);
  if (auth.response) return auth.response;
  const suppliers = await prisma.supplier.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    take: 200,
    select: {
      id: true, name: true, contactEmail: true, website: true, isActive: true,
      createdAt: true, updatedAt: true,
      _count: { select: { offers: true } },
    },
  });
  return NextResponse.json({ data: suppliers }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const auth = await requireAdminRole(request, SUPPLIER_ROLES);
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
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const contactEmail = input.contactEmail === undefined ? undefined :
    typeof input.contactEmail === "string" ? input.contactEmail.trim().toLowerCase() : input.contactEmail;
  const website = input.website === undefined ? undefined :
    typeof input.website === "string" ? input.website.trim() : input.website;

  if (!name || name.length > 160 || !validOptionalEmail(contactEmail) || !validOptionalWebsite(website))
    return NextResponse.json({ error: "Provide a supplier name and valid optional contact email and HTTP(S) website." }, { status: 400 });

  const supplier = await prisma.$transaction(async (tx) => {
    const created = await tx.supplier.create({
      data: { name, contactEmail: contactEmail || null, website: website || null },
      select: { id: true, name: true, contactEmail: true, website: true, isActive: true, createdAt: true },
    });
    await writeAuditLog(request, {
      actorId: auth.session!.user.id, action: "supplier.created",
      entityType: "supplier", entityId: created.id,
      metadata: { name: created.name },
    }, tx);
    return created;
  });
  return NextResponse.json({ data: supplier }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
