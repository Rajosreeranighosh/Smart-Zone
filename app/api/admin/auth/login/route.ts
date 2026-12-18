import { NextRequest, NextResponse } from "next/server";
import { readBoundedBody } from "@/app/lib/request-body";
import { createAdminSession, setAdminSessionCookie, verifyPassword } from "@/app/lib/admin-auth";
import { requireSameOrigin } from "@/app/lib/request-security";
import { prisma } from "@/app/lib/prisma";
import { clearLoginFailures, createLoginThrottleKey, getLoginClientIp, isLoginBlocked, recordLoginFailure } from "@/app/lib/login-rate-limit";
import { writeAuditLog } from "@/app/lib/audit-log";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;

  const rawBody = await readBoundedBody(request, 16000);
  if (rawBody === null) return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(rawBody); } catch {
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
    await writeAuditLog(request, {
      action: "auth.login_failed",
      entityType: "authentication",
      metadata: { reason: "invalid_credentials", rateLimited: retryAfter > 0 },
    });
    if (retryAfter > 0) {
      return NextResponse.json(
        { error: "Too many login attempts. Try again later." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      );
    }
    return NextResponse.json({ error: "Email or password is incorrect." }, { status: 401 });
  }

  await clearLoginFailures(throttleKey);
  const { token, expiresAt } = await prisma.$transaction(async (tx) => {
    const session = await createAdminSession(user.id, tx);
    await writeAuditLog(request, {
      actorId: user.id,
      action: "auth.login_succeeded",
      entityType: "authentication",
    }, tx);
    return session;
  });
  const response = NextResponse.json({ authenticated: true });
  setAdminSessionCookie(response, token, expiresAt);
  return response;
}
