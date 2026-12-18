import { NextRequest, NextResponse } from "next/server";
import { UserRole, Prisma } from "@prisma/client";
import { requireAdminRole } from "@/app/lib/admin-auth";
import { prisma } from "@/app/lib/prisma";

export const runtime = "nodejs";

/** ADMIN-only, cursor-paginated access to operational audit records. */
export async function GET(request: NextRequest) {
  const auth = await requireAdminRole(request, [UserRole.ADMIN]);
  if (auth.response) return auth.response;

  const params = request.nextUrl.searchParams;
  const rawLimit = params.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  const cursor = params.get("cursor");
  const action = params.get("action");
  const entityType = params.get("entityType");

  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (cursor !== null && (!cursor || cursor.length > 64)) ||
      (action !== null && (!action.trim() || action.length > 80)) ||
      (entityType !== null && (!entityType.trim() || entityType.length > 80))) {
    return NextResponse.json({ error: "Invalid audit-log filters." }, { status: 400 });
  }

  const where: Prisma.AuditLogWhereInput = {
    ...(action ? { action } : {}),
    ...(entityType ? { entityType } : {}),
  };
  const rows = await prisma.auditLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: limit + 1,
    select: {
      id: true,
      action: true,
      entityType: true,
      entityId: true,
      metadata: true,
      ipAddress: true,
      userAgent: true,
      createdAt: true,
      actor: { select: { id: true, email: true, name: true } },
    },
  });

  const hasMore = rows.length > limit;
  const data = rows.slice(0, limit);
  return NextResponse.json({
    data,
    nextCursor: hasMore ? data[data.length - 1]?.id ?? null : null,
  }, { headers: { "Cache-Control": "no-store" } });
}
