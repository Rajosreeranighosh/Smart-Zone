import { NextRequest, NextResponse } from "next/server";
import { categories, products } from "@/app/lib/products";

export const dynamic = "force-static";

export function GET(request: NextRequest) {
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

  const normalizedQuery = query.toLocaleLowerCase("en");
  const filteredProducts = products.filter((product) => {
    const matchesCategory = category === "All" || product.category === category;
    const searchableText = `${product.name} ${product.category} ${product.description}`.toLocaleLowerCase("en");
    return matchesCategory && searchableText.includes(normalizedQuery);
  });

  return NextResponse.json(
    {
      data: filteredProducts,
      count: filteredProducts.length,
      filters: { q: query, category },
    },
    {
      headers: {
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
      },
    },
  );
}
