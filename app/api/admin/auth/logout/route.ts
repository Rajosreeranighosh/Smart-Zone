import { NextRequest, NextResponse } from "next/server";
import { clearAdminSessionCookie, hashSessionToken, ADMIN_SESSION_COOKIE } from "@/app/lib/admin-auth";
import { requireSameOrigin } from "@/app/lib/request-security";
import { prisma } from "@/app/lib/prisma";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;

  const token = request.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  if (token && token.length <= 128) {
    await prisma.adminSession.updateMany({
      where: { tokenHash: hashSessionToken(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  const response = NextResponse.json({ authenticated: false });
  clearAdminSessionCookie(response);
  return response;
}
