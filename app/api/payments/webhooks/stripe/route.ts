import { NextRequest, NextResponse } from "next/server";
import { handleStripeWebhook } from "@/app/lib/payment-webhooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const result = await handleStripeWebhook(request);
    return new NextResponse(result.body, {
      status: result.status,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  } catch {
    return new NextResponse("Webhook temporarily unavailable.", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}
