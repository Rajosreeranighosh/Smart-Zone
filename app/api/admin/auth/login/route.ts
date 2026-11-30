import { NextRequest, NextResponse } from "next/server";
import { createAdminSession, setAdminSessionCookie, verifyPassword } from "@/app/lib/admin-auth";
import { requireSameOrigin } from "@/app/lib/request-security";
import { prisma } from "@/app/lib/prisma";
import { clearLoginFailures, createLoginThrottleKey, getLoginClientIp, isLoginBlocked, recordLoginFailure } from "@/app/lib/login-rate-limit";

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

  const throttleKey = createLoginThrottleKey(email, getLoginClientIp(request));
  const retryAfter = await isLoginBlocked(throttleKey);
  if (retryAfter > 0) {
    return NextResponse.json(
      { error: "Too many login attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }

  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { id: true, passwordHash: true, isActive: true },
  });
  if (!user?.isActive || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    const retryAfter = await recordLoginFailure(throttleKey);
    if (retryAfter > 0) {
      return NextResponse.json(
        { error: "Too many login attempts. Try again later." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      );
    }
    return NextResponse.json({ error: "Email or password is incorrect." }, { status: 401 });
  }

  await clearLoginFailures(throttleKey);
  const { token, expiresAt } = await createAdminSession(user.id);
  const response = NextResponse.json({ authenticated: true });
  setAdminSessionCookie(response, token, expiresAt);
  return response;
}
