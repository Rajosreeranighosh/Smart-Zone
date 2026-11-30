import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const prismaMock = vi.hoisted(() => ({
  product: { findMany: vi.fn() },
}));
vi.mock("@/app/lib/prisma", () => ({ prisma: prismaMock }));

import { GET } from "@/app/api/products/route";

describe("public product catalogue API", () => {
  beforeEach(() => {
    prismaMock.product.findMany.mockReset();
  });

  it("queries only published products and returns safe public fields", async () => {
    prismaMock.product.findMany.mockResolvedValue([{
      id: "p-1",
      slug: "headphones",
      name: "Headphones",
      description: "Wireless audio",
      category: "Electronics",
      prices: [{ currency: "BDT", amount: BigInt(469000) }],
      images: [{ id: "img-1", url: "https://cdn.example/item.webp", altText: "Headphones", position: 0 }],
    }]);

    const response = await GET(new NextRequest("https://shop.example/api/products?q=head&category=Electronics"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      count: 1,
      data: [{
        id: "p-1",
        prices: [{ currency: "BDT", amountMinor: "469000" }],
      }],
    });

    const args = prismaMock.product.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({ status: "PUBLISHED", category: "Electronics" });
    expect(args.where.OR).toHaveLength(3);
    expect(args.select).toMatchObject({ id: true, slug: true, prices: { select: { currency: true, amount: true } } });
    expect(args.select).not.toHaveProperty("supplierOffers");
    expect(args.select).not.toHaveProperty("inventory");
    expect(args.select).not.toHaveProperty("auditLogs");
  });

  it("returns an empty catalogue when no published products exist", async () => {
    prismaMock.product.findMany.mockResolvedValue([]);
    const response = await GET(new NextRequest("https://shop.example/api/products"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [], count: 0 });
  });

  it("rejects invalid filters before querying the database", async () => {
    const response = await GET(new NextRequest("https://shop.example/api/products?category=Unknown"));
    expect(response.status).toBe(400);
    expect(prismaMock.product.findMany).not.toHaveBeenCalled();
  });

  it("does not fall back to demo products when the database is unavailable", async () => {
    prismaMock.product.findMany.mockRejectedValue(new Error("database unavailable"));
    const response = await GET(new NextRequest("https://shop.example/api/products"));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
