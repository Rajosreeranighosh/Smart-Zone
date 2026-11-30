import { NextRequest, NextResponse } from "next/server";
import { clearAdminSessionCookie, hashSessionToken, ADMIN_SESSION_COOKIE } from "@/app/lib/admin-auth";
import { requireSameOrigin } from "@/app/lib/request-security";
import { prisma } from "@/app/lib/prisma";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;

  const token = request.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  if (token && token.length <= 128) {
    await prisma.$transaction(async (tx) => {
      const session = await tx.adminSession.findUnique({
        where: { tokenHash: hashSessionToken(token) },
        select: { userId: true, revokedAt: true },
      });
      if (session && !session.revokedAt) {
        await tx.adminSession.updateMany({
          where: { tokenHash: hashSessionToken(token), revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await writeAuditLog(request, {
          actorId: session.userId,
          action: "auth.logout",
          entityType: "authentication",
        }, tx);
      }
    });
  }
  const response = NextResponse.json({ authenticated: false });
  clearAdminSessionCookie(response);
  return response;
}
