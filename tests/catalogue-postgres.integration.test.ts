import { afterAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { CurrencyCode, UserRole } from "@prisma/client";
import { prisma } from "@/app/lib/prisma";
import { createAdminSession, ADMIN_SESSION_COOKIE } from "@/app/lib/admin-auth";
import { POST as createProduct } from "@/app/api/admin/products/route";
import { PATCH as updateProduct } from "@/app/api/admin/products/[id]/route";
import { listPublishedCategories, listPublishedProducts } from "@/app/lib/public-products";

const databaseAvailable = Boolean(process.env.DATABASE_URL);
const createdProductIds: string[] = [];
const createdUserIds: string[] = [];

afterAll(async () => {
  if (createdProductIds.length) {
    await prisma.product.deleteMany({ where: { id: { in: createdProductIds } } });
  }
  if (createdUserIds.length) {
    await prisma.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
    await prisma.adminSession.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
});

describe.skipIf(!databaseAvailable)("PostgreSQL catalogue integration", () => {
  it("creates a draft, preserves BDT/USD minor units, publishes it, and exposes only published data", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const user = await prisma.user.create({
      data: { email: `catalogue-test-${suffix}@example.test`, name: "Catalogue Integration", role: UserRole.ADMIN },
    });
    createdUserIds.push(user.id);
    const session = await createAdminSession(user.id);
    const cookie = `${ADMIN_SESSION_COOKIE}=${session.token}`;
    const request = (path: string, method: string, body: unknown) => new NextRequest(
      `https://shop.example${path}`,
      { method, headers: { origin: "https://shop.example", cookie, "content-type": "application/json" }, body: JSON.stringify(body) },
    );

    const createResponse = await createProduct(request("/api/admin/products", "POST", {
      name: "Integration Sample", slug: `integration-sample-${suffix}`,
      description: "Created through the admin API integration test.",
      category: "Integration Only", amountMinor: 12345, currency: "BDT",
    }));
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()).data as { id: string; status: string };
    createdProductIds.push(created.id);
    expect(created.status).toBe("DRAFT");

    await prisma.productPrice.create({
      data: { productId: created.id, currency: CurrencyCode.USD, amount: BigInt(9876) },
    });
    const stored = await prisma.product.findUniqueOrThrow({
      where: { id: created.id }, include: { prices: true },
    });
    expect(stored.prices.map((price) => [price.currency, price.amount.toString()])).toEqual([
      ["BDT", "12345"], ["USD", "9876"],
    ]);

    expect((await listPublishedProducts()).some((product) => product.id === created.id)).toBe(false);
    expect(await listPublishedCategories()).not.toContain("Integration Only");

    const publishResponse = await updateProduct(
      request(`/api/admin/products/${created.id}`, "PATCH", { status: "PUBLISHED" }),
      { params: Promise.resolve({ id: created.id }) },
    );
    expect(publishResponse.status).toBe(200);
    expect((await publishResponse.json()).data.status).toBe("PUBLISHED");

    const publicProduct = (await listPublishedProducts({ category: "Integration Only" }))
      .find((product) => product.id === created.id);
    expect(publicProduct?.prices).toEqual([
      { currency: "BDT", amountMinor: "12345" },
      { currency: "USD", amountMinor: "9876" },
    ]);
    expect(await listPublishedCategories()).toContain("Integration Only");

    const archiveResponse = await updateProduct(
      request(`/api/admin/products/${created.id}`, "PATCH", { status: "ARCHIVED" }),
      { params: Promise.resolve({ id: created.id }) },
    );
    expect(archiveResponse.status).toBe(200);
    expect((await listPublishedProducts()).some((product) => product.id === created.id)).toBe(false);
  });
});
