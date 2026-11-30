import { createHash } from "node:crypto";
import { prisma } from "@/app/lib/prisma";

export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_RATE_LIMIT_MAX_ATTEMPTS = 5;

function getThrottleKey(email: string, clientIp: string): string {
  return createHash("sha256")
    .update(email.trim().toLowerCase())
    .update("\\0")
    .update(clientIp)
    .digest("hex");
}

/**
 * x-real-ip must be set by the trusted reverse proxy, which must overwrite
 * any client-supplied value. Without it, the email still receives a shared
 * per-account throttle key.
 */
export function getLoginClientIp(request: Request): string {
  const value = request.headers.get("x-real-ip")?.trim();
  return value && value.length <= 64 ? value : "unknown";
}

export async function isLoginBlocked(key: string): Promise<number> {
  const record = await prisma.loginRateLimit.findUnique({
    where: { key },
    select: { blockedUntil: true },
  });
  if (!record?.blockedUntil) return 0;
  return Math.max(0, Math.ceil((record.blockedUntil.getTime() - Date.now()) / 1000));
}

export async function recordLoginFailure(key: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ attempts: number; blocked_until: Date | null }>>`
    INSERT INTO "login_rate_limits" ("key", "window_started_at", "attempts", "blocked_until", "updated_at")
    VALUES (${key}, NOW(), 1, NULL, NOW())
    ON CONFLICT ("key") DO UPDATE SET
      "attempts" = CASE
        WHEN "login_rate_limits"."window_started_at" <= NOW() - INTERVAL '15 minutes' THEN 1
        ELSE "login_rate_limits"."attempts" + 1
      END,
      "window_started_at" = CASE
        WHEN "login_rate_limits"."window_started_at" <= NOW() - INTERVAL '15 minutes' THEN NOW()
        ELSE "login_rate_limits"."window_started_at"
      END,
      "blocked_until" = CASE
        WHEN "login_rate_limits"."window_started_at" <= NOW() - INTERVAL '15 minutes' THEN NULL
        WHEN "login_rate_limits"."attempts" + 1 >= 5 THEN NOW() + INTERVAL '15 minutes'
        ELSE "login_rate_limits"."blocked_until"
      END,
      "updated_at" = NOW()
    RETURNING "attempts", "blocked_until"
  `;
  const row = rows[0];
  if (!row?.blocked_until) return 0;
  return Math.max(0, Math.ceil((row.blocked_until.getTime() - Date.now()) / 1000));
}

export async function clearLoginFailures(key: string): Promise<void> {
  await prisma.loginRateLimit.deleteMany({ where: { key } });
}

export function createLoginThrottleKey(email: string, clientIp: string): string {
  return getThrottleKey(email, clientIp);
}
