import { NextRequest, NextResponse } from "next/server";
import { getAdminSession } from "@/app/lib/admin-auth";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  return NextResponse.json({ user: session.user });
}
