import { NextRequest, NextResponse } from "next/server";
import { listPublishedCategories, listPublishedProducts } from "@/app/lib/public-products";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const query = searchParams.get("q")?.trim() ?? "";
  const category = searchParams.get("category")?.trim() ?? "All";
  if (query.length > 100) return NextResponse.json({ error: "Search query must be 100 characters or fewer." }, { status: 400 });
  if (category.length > 80 || (category !== "All" && category.length === 0)) {
    return NextResponse.json({ error: "Category must be 80 characters or fewer." }, { status: 400 });
  }

  try {
    // Keep database reads sequential so a failed catalogue query cannot leave a
    // second in-flight query producing an unhandled rejection during outages.
    const data = await listPublishedProducts({ q: query, category });
    const categories = await listPublishedCategories();
    return NextResponse.json(
      { data, count: data.length, categories, filters: { q: query, category } },
      { headers: { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" } },
    );
  } catch {
    return NextResponse.json(
      { error: "The product catalogue is temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
