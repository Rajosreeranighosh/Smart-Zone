import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  tx: {
    order: { findUnique: vi.fn(), create: vi.fn() },
    product: { findMany: vi.fn() },
    $executeRaw: vi.fn(),
    auditLog: { create: vi.fn() },
  },
  prisma: { $transaction: vi.fn() },
  writeAuditLog: vi.fn(),
}));
vi.mock("@/app/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/app/lib/audit-log", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { POST } from "@/app/api/orders/route";

const checkoutBody = {
  customerName: "Test Customer",
  customerEmail: "customer@example.com",
  customerPhone: "+8801700000000",
  currency: "BDT",
  shippingAddress1: "12 Test Road",
  shippingCity: "Satkhira",
  shippingCountry: "Bangladesh",
  items: [{ productId: "product-1", quantity: 2 }],
  // Untrusted price fields must be ignored by the server.
  unitPriceMinor: 1,
  totalMinor: 1,
};

function request(body: unknown = checkoutBody, key = "checkout-test-key-0001") {
  return new NextRequest("https://shop.example/api/orders", {
    method: "POST",
    headers: { origin: "https://shop.example", "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify(body),
  });
}

describe("public checkout API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) =>
      callback(mocks.tx));
    mocks.tx.order.findUnique.mockResolvedValue(null);
    mocks.tx.product.findMany.mockResolvedValue([{
      id: "product-1",
      slug: "sample-product",
      name: "Sample Product",
      inventoryPolicy: "TRACK_QUANTITY",
      prices: [{ amount: 12500n }],
    }]);
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.order.create.mockResolvedValue({
      id: "order-1", status: "PENDING", paymentStatus: "UNPAID",
      currency: "BDT", totalMinor: 25000n, createdAt: new Date("2026-11-30T12:00:00.000Z"),
    });
  });

  it("calculates totals from published database prices and reserves stock atomically", async () => {
    const response = await POST(request());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      data: { id: "order-1", paymentStatus: "UNPAID", totalMinor: "25000" },
      replayed: false,
    });
    expect(mocks.tx.product.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["product-1"] }, status: "PUBLISHED" },
    }));
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    const createArgs = mocks.tx.order.create.mock.calls[0][0];
    expect(createArgs.data.subtotalMinor).toBe(25000n);
    expect(createArgs.data.totalMinor).toBe(25000n);
    expect(createArgs.data.items.create[0]).toMatchObject({
      productId: "product-1", productName: "Sample Product",
      quantity: 2, unitPriceMinor: 12500n, lineTotalMinor: 25000n,
    });
    expect(createArgs.data).not.toHaveProperty("paymentStatus");
    expect(mocks.writeAuditLog).toHaveBeenCalled();
  });

  it("returns the existing order for an idempotent retry without reserving stock twice", async () => {
    mocks.tx.order.findUnique.mockResolvedValue({
      id: "order-existing", status: "PENDING", paymentStatus: "UNPAID",
      currency: "BDT", totalMinor: 25000n, createdAt: new Date("2026-11-30T12:00:00.000Z"),
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { id: "order-existing" }, replayed: true });
    expect(mocks.tx.product.findMany).not.toHaveBeenCalled();
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
    expect(mocks.tx.order.create).not.toHaveBeenCalled();
  });

  it("rejects insufficient stock and does not create an order", async () => {
    mocks.tx.$executeRaw.mockResolvedValue(0);
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "Insufficient stock for one or more products." });
    expect(mocks.tx.order.create).not.toHaveBeenCalled();
  });

  it("rejects missing idempotency keys and invalid quantities before database access", async () => {
    const missingKey = new NextRequest("https://shop.example/api/orders", {
      method: "POST", headers: { origin: "https://shop.example", "content-type": "application/json" },
      body: JSON.stringify(checkoutBody),
    });
    expect((await POST(missingKey)).status).toBe(400);
    expect((await POST(request({ ...checkoutBody, items: [{ productId: "product-1", quantity: 0 }] }))).status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects cross-origin checkout requests", async () => {
    const crossOrigin = new NextRequest("https://shop.example/api/orders", {
      method: "POST",
      headers: { origin: "https://attacker.example", "content-type": "application/json", "idempotency-key": "checkout-test-key-0001" },
      body: JSON.stringify(checkoutBody),
    });
    expect((await POST(crossOrigin)).status).toBe(403);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});
