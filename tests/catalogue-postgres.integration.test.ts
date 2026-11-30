import { afterAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { CurrencyCode, UserRole } from "@prisma/client";
import { prisma } from "@/app/lib/prisma";
import { createAdminSession, ADMIN_SESSION_COOKIE } from "@/app/lib/admin-auth";
import { POST as createProduct } from "@/app/api/admin/products/route";
import { PATCH as updateProduct } from "@/app/api/admin/products/[id]/route";
import { listPublishedCategories, listPublishedProducts } from "@/app/lib/public-products";
import { POST as createOrder } from "@/app/api/orders/route";

const databaseAvailable = Boolean(process.env.DATABASE_URL);
const createdProductIds: string[] = [];
const createdOrderIds: string[] = [];
const createdUserIds: string[] = [];

afterAll(async () => {
  if (createdOrderIds.length) await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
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

  it("creates orders using database prices, reserves stock once, and safely replays idempotent checkout", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const product = await prisma.product.create({
      data: {
        slug: `checkout-product-${suffix}`,
        name: "Checkout Integration Product",
        description: "A product created for checkout integration coverage.",
        category: "Checkout Integration",
        status: "PUBLISHED",
        prices: { create: { currency: CurrencyCode.BDT, amount: 15000n } },
        inventory: { create: { quantityOnHand: 5, quantityHeld: 0 } },
      },
    });
    createdProductIds.push(product.id);
    const key = `checkout-integration-${suffix}`;
    const checkoutRequest = (quantity: number, idempotencyKey = key) => new NextRequest(
      "https://shop.example/api/orders",
      {
        method: "POST",
        headers: {
          origin: "https://shop.example",
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({
          customerName: "Checkout Integration",
          customerEmail: "checkout@example.test",
          customerPhone: "+8801700000000",
          currency: "BDT",
          shippingAddress1: "12 Integration Road",
          shippingCity: "Satkhira",
          shippingCountry: "Bangladesh",
          items: [{ productId: product.id, quantity }],
          totalMinor: 1,
          unitPriceMinor: 1,
        }),
      },
    );

    const firstResponse = await createOrder(checkoutRequest(2));
    expect(firstResponse.status).toBe(201);
    const first = (await firstResponse.json()).data as { id: string; totalMinor: string; paymentStatus: string };
    createdOrderIds.push(first.id);
    expect(first).toMatchObject({ totalMinor: "30000", paymentStatus: "UNPAID" });
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } }))
      .toMatchObject({ quantityOnHand: 5, quantityHeld: 2 });

    const replayResponse = await createOrder(checkoutRequest(2));
    expect(replayResponse.status).toBe(200);
    expect((await replayResponse.json()).data.id).toBe(first.id);
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } }))
      .toMatchObject({ quantityHeld: 2 });

    const unavailableKey = `checkout-insufficient-${suffix}`;
    const unavailableResponse = await createOrder(checkoutRequest(4, unavailableKey));
    expect(unavailableResponse.status).toBe(409);
    expect(await prisma.order.count({ where: { idempotencyKey: unavailableKey } })).toBe(0);
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } }))
      .toMatchObject({ quantityHeld: 2 });
  });

});
