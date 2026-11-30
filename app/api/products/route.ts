import { NextRequest, NextResponse } from "next/server";
import { categories } from "@/app/lib/products";
import { listPublishedProducts } from "@/app/lib/public-products";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const query = searchParams.get("q")?.trim() ?? "";
  const category = searchParams.get("category")?.trim() ?? "All";

  if (query.length > 100) {
    return NextResponse.json(
      { error: "Search query must be 100 characters or fewer." },
      { status: 400 },
    );
  }

  if (!categories.includes(category)) {
    return NextResponse.json(
      { error: "Unknown product category." },
      { status: 400 },
    );
  }

  try {
    const data = await listPublishedProducts({ q: query, category });
    return NextResponse.json(
      { data, count: data.length, filters: { q: query, category } },
      { headers: { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" } },
    );
  } catch {
    // Do not silently serve demo products when the production database is down.
    return NextResponse.json(
      { error: "The product catalogue is temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
