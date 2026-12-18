import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const prismaMock = vi.hoisted(() => ({ product: { findFirst: vi.fn() } }));
vi.mock("@/app/lib/prisma", () => ({ prisma: prismaMock }));

import ProductDetailPage from "@/app/products/[slug]/page";

describe("product detail database failure", () => {
  beforeEach(() => prismaMock.product.findFirst.mockReset());

  it("renders a recoverable message instead of crashing when PostgreSQL is unavailable", async () => {
    prismaMock.product.findFirst.mockRejectedValue(new Error("database unavailable"));
    const page = await ProductDetailPage({ params: Promise.resolve({ slug: "sample" }) });
    const html = renderToStaticMarkup(page);
    expect(html).toContain("Product temporarily unavailable");
    expect(html).toContain("try again in a moment");
    expect(html).toContain('href="/products/sample"');
    expect(html).toContain("Try again");
    expect(html).toContain('href="/"');
  });
});
