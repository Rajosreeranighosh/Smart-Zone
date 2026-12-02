import { NextRequest, NextResponse } from "next/server";

/**
 * Reject browser mutations without an exact same-origin Origin header.
 * Do not trust arbitrary forwarded-host headers: the request URL is built
 * by Next.js from the deployment's configured trusted proxy boundary.
 */
export function requireSameOrigin(request: NextRequest): NextResponse | null {
  const origin = request.headers.get("origin");
  if (!origin) {
    return NextResponse.json({ error: "Origin header required." }, { status: 403 });
  }

  try {
    const parsed = new URL(origin);
    const expected = request.nextUrl.origin;
    if (parsed.origin !== expected) {
      return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403 });
    }
    if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") {
      return NextResponse.json({ error: "Secure origin required." }, { status: 403 });
    }
    return null;
  } catch {
    return NextResponse.json({ error: "Invalid origin." }, { status: 403 });
  }
}
