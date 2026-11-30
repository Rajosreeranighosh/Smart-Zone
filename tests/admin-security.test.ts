import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { UserRole } from "@prisma/client";

const prismaMock = vi.hoisted(() => ({
  adminSession: { findUnique: vi.fn() },
  loginRateLimit: { findUnique: vi.fn(), deleteMany: vi.fn() },
  $queryRaw: vi.fn(),
}));

vi.mock("@/app/lib/prisma", () => ({ prisma: prismaMock }));

import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  clearAdminSessionCookie,
  createAdminSession,
  getAdminSession,
  hashPassword,
  hashSessionToken,
  requireAdminRole,
  setAdminSessionCookie,
  verifyPassword,
} from "@/app/lib/admin-auth";
import {
  clearLoginFailures,
  createLoginThrottleKey,
  getLoginClientIp,
  isLoginBlocked,
  recordLoginFailure,
} from "@/app/lib/login-rate-limit";

const activeSession = (overrides: Record<string, unknown> = {}) => ({
  id: "session-1",
  expiresAt: new Date(Date.now() + 60_000),
  revokedAt: null,
  user: { id: "user-1", email: "admin@example.com", name: "Admin", role: UserRole.ADMIN, isActive: true },
  ...overrides,
});

describe("admin password and token primitives", () => {
  it("hashes passwords with independent salts and verifies the correct password", async () => {
    const first = await hashPassword("correct horse battery staple");
    const second = await hashPassword("correct horse battery staple");
    expect(first).not.toBe(second);
    expect(await verifyPassword("correct horse battery staple", first)).toBe(true);
    expect(await verifyPassword("wrong password", first)).toBe(false);
  });

  it("rejects malformed and wrong-length password hashes", async () => {
    expect(await verifyPassword("password", "plain-text")).toBe(false);
    expect(await verifyPassword("password", "scrypt$aa$abcd")).toBe(false);
    expect(await verifyPassword("password", "scrypt$zz$" + "a".repeat(128))).toBe(false);
  });

  it("hashes session tokens deterministically without returning the token", () => {
    const token = "a-secret-session-token";
    expect(hashSessionToken(token)).toBe(hashSessionToken(token));
    expect(hashSessionToken(token)).not.toContain(token);
    expect(hashSessionToken(token)).toHaveLength(64);
  });
});

describe("admin sessions and authorization", () => {
  beforeEach(() => prismaMock.adminSession.findUnique.mockReset());

  it("creates a random session and stores only its token hash", async () => {
    const created = vi.fn().mockResolvedValue({});
    const original = prismaMock.adminSession;
    (original as unknown as { create?: unknown }).create = created;
    const result = await createAdminSession("user-1");
    expect(result.token).toHaveLength(43);
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(created).toHaveBeenCalledOnce();
    const data = created.mock.calls[0][0].data;
    expect(data.tokenHash).toBe(hashSessionToken(result.token));
    expect(data.tokenHash).not.toBe(result.token);
    expect(data.expiresAt.getTime()).toBeGreaterThan(Date.now() + (ADMIN_SESSION_TTL_SECONDS - 2) * 1000);
  });

  it("accepts a valid session", async () => {
    prismaMock.adminSession.findUnique.mockResolvedValue(activeSession());
    const request = new NextRequest("https://shop.example/api/admin/auth/me", {
      headers: { cookie: `${ADMIN_SESSION_COOKIE}=token-value` },
    });
    await expect(getAdminSession(request)).resolves.toMatchObject({ id: "session-1", user: { role: UserRole.ADMIN } });
  });

  it.each([
    ["missing session", null],
    ["revoked session", activeSession({ revokedAt: new Date() })],
    ["expired session", activeSession({ expiresAt: new Date(Date.now() - 1_000) })],
    ["inactive user", activeSession({ user: { ...activeSession().user, isActive: false } })],
  ])("rejects %s", async (_label, record) => {
    prismaMock.adminSession.findUnique.mockResolvedValue(record);
    const request = new NextRequest("https://shop.example/api/admin/auth/me", {
      headers: { cookie: `${ADMIN_SESSION_COOKIE}=token-value` },
    });
    await expect(getAdminSession(request)).resolves.toBeNull();
  });

  it("rejects missing and overlong session cookies without a database lookup", async () => {
    const missing = new NextRequest("https://shop.example/api/admin/auth/me");
    await expect(getAdminSession(missing)).resolves.toBeNull();
    const overlong = new NextRequest("https://shop.example/api/admin/auth/me", {
      headers: { cookie: `${ADMIN_SESSION_COOKIE}=${"x".repeat(129)}` },
    });
    await expect(getAdminSession(overlong)).resolves.toBeNull();
    expect(prismaMock.adminSession.findUnique).not.toHaveBeenCalled();
  });

  it("allows authorized roles and denies unauthorized roles", async () => {
    prismaMock.adminSession.findUnique.mockResolvedValue(activeSession());
    const request = new NextRequest("https://shop.example/api/admin/products");
    const allowed = await requireAdminRole(request, [UserRole.ADMIN, UserRole.CATALOG_MANAGER]);
    expect(allowed.session?.user.role).toBe(UserRole.ADMIN);
    expect(allowed.response).toBeNull();

    prismaMock.adminSession.findUnique.mockResolvedValue(activeSession({
      user: { ...activeSession().user, role: UserRole.SUPPORT },
    }));
    const denied = await requireAdminRole(request, [UserRole.ADMIN]);
    expect(denied.session).toBeNull();
    expect(denied.response?.status).toBe(403);
  });

  it("returns 401 when there is no valid session", async () => {
    prismaMock.adminSession.findUnique.mockResolvedValue(null);
    const request = new NextRequest("https://shop.example/api/admin/products");
    const result = await requireAdminRole(request, [UserRole.ADMIN]);
    expect(result.response?.status).toBe(401);
  });

  it("sets and clears secure cookie attributes", () => {
    const response = NextResponse.json({});
    setAdminSessionCookie(response, "session-token", new Date(Date.now() + 60_000));
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=strict");
    expect(setCookie).toContain(ADMIN_SESSION_COOKIE);
    const cleared = NextResponse.json({});
    clearAdminSessionCookie(cleared);
    expect(cleared.headers.get("set-cookie")).toContain("1970");
  });
});

describe("persistent login throttling", () => {
  beforeEach(() => {
    prismaMock.loginRateLimit.findUnique.mockReset();
    prismaMock.loginRateLimit.deleteMany.mockReset();
    prismaMock.$queryRaw.mockReset();
  });

  it("normalizes email and separates throttle keys by client IP", () => {
    expect(createLoginThrottleKey(" ADMIN@Example.com ", "203.0.113.1"))
      .toBe(createLoginThrottleKey("admin@example.com", "203.0.113.1"));
    expect(createLoginThrottleKey("admin@example.com", "203.0.113.1"))
      .not.toBe(createLoginThrottleKey("admin@example.com", "203.0.113.2"));
  });

  it("uses the trusted proxy IP header and safely falls back", () => {
    expect(getLoginClientIp(new Request("https://shop.example", { headers: { "x-real-ip": "203.0.113.8" } })))
      .toBe("203.0.113.8");
    expect(getLoginClientIp(new Request("https://shop.example"))).toBe("unknown");
    expect(getLoginClientIp(new Request("https://shop.example", { headers: { "x-real-ip": "x".repeat(65) } })))
      .toBe("unknown");
  });

  it("returns zero when no block exists and rounds remaining time up", async () => {
    prismaMock.loginRateLimit.findUnique.mockResolvedValue(null);
    await expect(isLoginBlocked("key")).resolves.toBe(0);
    prismaMock.loginRateLimit.findUnique.mockResolvedValue({ blockedUntil: new Date(Date.now() + 1_100) });
    const seconds = await isLoginBlocked("key");
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(2);
  });

  it("persists failed-attempt updates through a parameterized SQL upsert", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ attempts: 5, blocked_until: new Date(Date.now() + 60_000) }]);
    const retryAfter = await recordLoginFailure("hashed-key");
    expect(retryAfter).toBeGreaterThan(0);
    expect(prismaMock.$queryRaw).toHaveBeenCalledOnce();
  });

  it("clears the matching throttle record after successful login", async () => {
    prismaMock.loginRateLimit.deleteMany.mockResolvedValue({ count: 1 });
    await clearLoginFailures("hashed-key");
    expect(prismaMock.loginRateLimit.deleteMany).toHaveBeenCalledWith({ where: { key: "hashed-key" } });
  });
});
