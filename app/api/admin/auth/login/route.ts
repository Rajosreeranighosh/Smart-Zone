import { NextRequest, NextResponse } from "next/server";
import { createAdminSession, setAdminSessionCookie, verifyPassword } from "@/app/lib/admin-auth";
import { requireSameOrigin } from "@/app/lib/request-security";
import { prisma } from "@/app/lib/prisma";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });

  const { email, password } = body as Record<string, unknown>;
  if (typeof email !== "string" || typeof password !== "string" ||
      email.length > 254 || password.length < 1 || password.length > 128)
    return NextResponse.json({ error: "Email or password is incorrect." }, { status: 401 });

  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { id: true, passwordHash: true, isActive: true },
  });
  if (!user?.isActive || !user.passwordHash || !(await verifyPassword(password, user.passwordHash)))
    return NextResponse.json({ error: "Email or password is incorrect." }, { status: 401 });

  const { token, expiresAt } = await createAdminSession(user.id);
  const response = NextResponse.json({ authenticated: true });
  setAdminSessionCookie(response, token, expiresAt);
  return response;
}
