import { afterAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { CurrencyCode, UserRole } from "@prisma/client";
import { prisma } from "@/app/lib/prisma";
import { createAdminSession, ADMIN_SESSION_COOKIE } from "@/app/lib/admin-auth";
import { POST as createProduct } from "@/app/api/admin/products/route";
import { PATCH as updateProduct } from "@/app/api/admin/products/[id]/route";
import { listPublishedCategories, listPublishedProducts } from "@/app/lib/public-products";
import { POST as createOrder } from "@/app/api/orders/route";
import { PATCH as changeOrderStatus } from "@/app/api/admin/orders/[id]/route";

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


  it("cancels a stock-reserved order once, releases exactly once, and audits atomically", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const user = await prisma.user.create({ data: { email: `order-cancel-${suffix}@example.test`, name: "Order Operations", role: UserRole.ADMIN } });
    createdUserIds.push(user.id);
    const session = await createAdminSession(user.id);
    const cookie = `${ADMIN_SESSION_COOKIE}=${session.token}`;
    const product = await prisma.product.create({
      data: {
        slug: `cancel-product-${suffix}`, name: "Cancellation Test Product",
        description: "Reservation release test.", category: "Test", status: "PUBLISHED",
        prices: { create: { currency: CurrencyCode.BDT, amount: 2500n } },
        inventory: { create: { quantityOnHand: 10, quantityHeld: 0 } },
      },
    });
    createdProductIds.push(product.id);
    const checkout = new NextRequest("https://shop.example/api/orders", {
      method: "POST", headers: { origin: "https://shop.example", "content-type": "application/json", "idempotency-key": `cancel-order-${suffix}` },
      body: JSON.stringify({
        customerName: "Cancel Test", customerEmail: "cancel@example.test", customerPhone: "+8801700000000",
        currency: "BDT", shippingAddress1: "1 Test Road", shippingCity: "Satkhira",
        shippingCountry: "Bangladesh", items: [{ productId: product.id, quantity: 3 }],
      }),
    });
    const checkoutResponse = await createOrder(checkout);
    expect(checkoutResponse.status).toBe(201);
    const orderId = (await checkoutResponse.json()).data.id as string;
    createdOrderIds.push(orderId);
    expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: orderId, action: "order.created" } })).toBe(1);
    expect(await prisma.orderItem.findFirst({ where: { orderId } })).toMatchObject({ stockReserved: true, quantity: 3 });
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } })).toMatchObject({ quantityHeld: 3 });

    const cancel = () => changeOrderStatus(new NextRequest(`https://shop.example/api/admin/orders/${orderId}`, {
      method: "PATCH", headers: { origin: "https://shop.example", cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "CANCELLED", reason: "Customer requested cancellation" }),
    }), { params: Promise.resolve({ id: orderId }) });

    const first = await cancel();
    expect(first.status).toBe(200);
    expect((await first.json()).data).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID" });
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } })).toMatchObject({ quantityHeld: 0 });
    const second = await cancel();
    expect(second.status).toBe(409);
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } })).toMatchObject({ quantityHeld: 0 });
    expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: orderId, action: "order.cancelled" } })).toBe(1);
  });

  it("rolls back cancellation and audit when a recorded stock reservation cannot be released", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const user = await prisma.user.create({ data: { email: `order-mismatch-${suffix}@example.test`, name: "Order Operations", role: UserRole.ADMIN } });
    createdUserIds.push(user.id);
    const session = await createAdminSession(user.id);
    const cookie = `${ADMIN_SESSION_COOKIE}=${session.token}`;
    const product = await prisma.product.create({
      data: {
        slug: `mismatch-product-${suffix}`, name: "Reservation Mismatch Product",
        description: "Mismatch rollback test.", category: "Test", status: "PUBLISHED",
        prices: { create: { currency: CurrencyCode.BDT, amount: 1800n } },
        inventory: { create: { quantityOnHand: 8, quantityHeld: 0 } },
      },
    });
    createdProductIds.push(product.id);
    const checkout = new NextRequest("https://shop.example/api/orders", {
      method: "POST", headers: { origin: "https://shop.example", "content-type": "application/json", "idempotency-key": `mismatch-order-${suffix}` },
      body: JSON.stringify({
        customerName: "Mismatch Test", customerEmail: "mismatch@example.test", customerPhone: "+8801700000000",
        currency: "BDT", shippingAddress1: "2 Test Road", shippingCity: "Satkhira",
        shippingCountry: "Bangladesh", items: [{ productId: product.id, quantity: 2 }],
      }),
    });
    const checkoutResponse = await createOrder(checkout);
    expect(checkoutResponse.status).toBe(201);
    const orderId = (await checkoutResponse.json()).data.id as string;
    createdOrderIds.push(orderId);
    await prisma.inventoryRecord.update({ where: { productId: product.id }, data: { quantityHeld: 0 } });

    const response = await changeOrderStatus(new NextRequest(`https://shop.example/api/admin/orders/${orderId}`, {
      method: "PATCH", headers: { origin: "https://shop.example", cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "CANCELLED" }),
    }), { params: Promise.resolve({ id: orderId }) });
    expect(response.status).toBe(409);
    expect(await prisma.order.findUnique({ where: { id: orderId }, select: { status: true } })).toMatchObject({ status: "PENDING" });
    expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: orderId, action: "order.cancelled" } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { entityType: "order", entityId: orderId, action: "order.created" } })).toBe(1);
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } })).toMatchObject({ quantityHeld: 0 });
  });



  it("enforces sequential fulfilment transitions and ignores client payment-status claims", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const user = await prisma.user.create({ data: { email: `order-status-${suffix}@example.test`, name: "Order Admin", role: UserRole.ADMIN } });
    createdUserIds.push(user.id);
    const session = await createAdminSession(user.id);
    const product = await prisma.product.create({
      data: {
        slug: `status-product-${suffix}`, name: "Status Workflow Product",
        description: "Status transition test.", category: "Test", status: "PUBLISHED",
        prices: { create: { currency: CurrencyCode.BDT, amount: 900n } },
        inventory: { create: { quantityOnHand: 5, quantityHeld: 0 } },
      },
    });
    createdProductIds.push(product.id);
    const checkout = new NextRequest("https://shop.example/api/orders", {
      method: "POST", headers: { origin: "https://shop.example", "content-type": "application/json", "idempotency-key": `status-order-${suffix}` },
      body: JSON.stringify({
        customerName: "Status Test", customerEmail: "status@example.test", customerPhone: "+8801700000000",
        currency: "BDT", shippingAddress1: "3 Test Road", shippingCity: "Satkhira",
        shippingCountry: "Bangladesh", items: [{ productId: product.id, quantity: 1 }],
      }),
    });
    const checkoutResponse = await createOrder(checkout);
    expect(checkoutResponse.status).toBe(201);
    const orderId = (await checkoutResponse.json()).data.id as string;
    createdOrderIds.push(orderId);
    const request = (body: unknown) => new NextRequest(`https://shop.example/api/admin/orders/${orderId}`, {
      method: "PATCH",
      headers: { origin: "https://shop.example", cookie: `${ADMIN_SESSION_COOKIE}=${session.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    const valid = await changeOrderStatus(request({ status: "CONFIRMED", paymentStatus: "PAID" }), { params: Promise.resolve({ id: orderId }) });
    expect(valid.status).toBe(200);
    expect((await valid.json()).data).toMatchObject({ status: "CONFIRMED", paymentStatus: "UNPAID" });
    expect(await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, paymentStatus: true } }))
      .toMatchObject({ status: "CONFIRMED", paymentStatus: "UNPAID" });

    const skipped = await changeOrderStatus(request({ status: "SHIPPED" }), { params: Promise.resolve({ id: orderId }) });
    expect(skipped.status).toBe(409);
    expect(await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, paymentStatus: true } }))
      .toMatchObject({ status: "CONFIRMED", paymentStatus: "UNPAID" });
  });



  it("requires reconciliation before cancelling orders created before reservation tracking", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const user = await prisma.user.create({ data: { email: `legacy-order-${suffix}@example.test`, name: "Order Admin", role: UserRole.ADMIN } });
    createdUserIds.push(user.id);
    const session = await createAdminSession(user.id);
    const product = await prisma.product.create({
      data: {
        slug: `legacy-product-${suffix}`, name: "Legacy Reservation Product",
        description: "Legacy reservation test.", category: "Test", status: "PUBLISHED",
        prices: { create: { currency: CurrencyCode.BDT, amount: 1200n } },
        inventory: { create: { quantityOnHand: 6, quantityHeld: 0 } },
      },
    });
    createdProductIds.push(product.id);
    const checkout = new NextRequest("https://shop.example/api/orders", {
      method: "POST", headers: { origin: "https://shop.example", "content-type": "application/json", "idempotency-key": `legacy-order-${suffix}` },
      body: JSON.stringify({
        customerName: "Legacy Test", customerEmail: "legacy@example.test", customerPhone: "+8801700000000",
        currency: "BDT", shippingAddress1: "4 Test Road", shippingCity: "Satkhira",
        shippingCountry: "Bangladesh", items: [{ productId: product.id, quantity: 1 }],
      }),
    });
    const checkoutResponse = await createOrder(checkout);
    expect(checkoutResponse.status).toBe(201);
    const orderId = (await checkoutResponse.json()).data.id as string;
    createdOrderIds.push(orderId);
    await prisma.orderItem.updateMany({ where: { orderId }, data: { stockReserved: null } });

    const response = await changeOrderStatus(new NextRequest(`https://shop.example/api/admin/orders/${orderId}`, {
      method: "PATCH",
      headers: { origin: "https://shop.example", cookie: `${ADMIN_SESSION_COOKIE}=${session.token}`, "content-type": "application/json" },
      body: JSON.stringify({ status: "CANCELLED" }),
    }), { params: Promise.resolve({ id: orderId }) });
    expect(response.status).toBe(409);
    expect(await prisma.order.findUnique({ where: { id: orderId }, select: { status: true } })).toMatchObject({ status: "PENDING" });
    expect(await prisma.inventoryRecord.findUnique({ where: { productId: product.id } })).toMatchObject({ quantityHeld: 1 });
  });

});
