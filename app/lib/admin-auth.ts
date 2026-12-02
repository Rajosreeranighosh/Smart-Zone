import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { UserRole } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/app/lib/prisma";

const scrypt = promisify(scryptCallback);
export const ADMIN_SESSION_COOKIE = "smart_zone_admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 12;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, saltHex, keyHex] = encoded.split("$");
  if (algorithm !== "scrypt" || !saltHex || !keyHex || !/^[a-f0-9]+$/i.test(saltHex + keyHex)) return false;
  try {
    const expected = Buffer.from(keyHex, "hex");
    if (expected.length !== 64) return false;
    const actual = (await scrypt(password, Buffer.from(saltHex, "hex"), expected.length)) as Buffer;
    return timingSafeEqual(expected, actual);
  } catch { return false; }
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createAdminSession(
  userId: string,
  writer: Pick<Prisma.TransactionClient, "adminSession"> = prisma,
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_SECONDS * 1000);
  await writer.adminSession.create({ data: { userId, tokenHash: hashSessionToken(token), expiresAt } });
  return { token, expiresAt };
}

export async function getAdminSession(request: NextRequest) {
  const token = request.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  if (!token || token.length > 128) return null;
  const session = await prisma.adminSession.findUnique({
    where: { tokenHash: hashSessionToken(token) },
    select: { id: true, expiresAt: true, revokedAt: true,
      user: { select: { id: true, email: true, name: true, role: true, isActive: true } } },
  });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.isActive) return null;
  return { id: session.id, user: session.user };
}

export async function requireAdminRole(request: NextRequest, roles: UserRole[]) {
  const session = await getAdminSession(request);
  if (!session) return { session: null, response: NextResponse.json({ error: "Authentication required." }, { status: 401 }) };
  if (!roles.includes(session.user.role)) return { session: null, response: NextResponse.json({ error: "Insufficient permissions." }, { status: 403 }) };
  return { session, response: null };
}

export function setAdminSessionCookie(response: NextResponse, token: string, expiresAt: Date) {
  response.cookies.set(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "strict", path: "/", expires: expiresAt,
  });
}

export function clearAdminSessionCookie(response: NextResponse) {
  response.cookies.set(ADMIN_SESSION_COOKIE, "", {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "strict", path: "/", expires: new Date(0),
  });
}

export { UserRole };
