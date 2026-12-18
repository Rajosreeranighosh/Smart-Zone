import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { UserRole } from "@prisma/client";

const db = vi.hoisted(() => ({
  adminSession: { findUnique: vi.fn() },
  supplier: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
  supplierOffer: { findMany: vi.fn(), create: vi.fn() },
  product: { findUnique: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/app/lib/prisma", () => ({ prisma: db }));

import { ADMIN_SESSION_COOKIE } from "@/app/lib/admin-auth";
import { GET as suppliersGet, POST as suppliersPost } from "@/app/api/admin/suppliers/route";
import { GET as offersGet, POST as offersPost } from "@/app/api/admin/supplier-offers/route";

const session = (role: UserRole = UserRole.ADMIN) => ({
  id: "session-1", expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
  user: { id: "user-1", email: "admin@example.com", name: "Admin", role, isActive: true },
});
const cookie = { cookie: `${ADMIN_SESSION_COOKIE}=valid-session-token` };

beforeEach(() => {
  vi.clearAllMocks();
  db.adminSession.findUnique.mockResolvedValue(session());
});

describe("supplier API security", () => {
  it("allows catalog managers to list suppliers but excludes sourcing costs", async () => {
    db.adminSession.findUnique.mockResolvedValue(session(UserRole.CATALOG_MANAGER));
    db.supplier.findMany.mockResolvedValue([{ id: "s1", name: "Acme", _count: { offers: 1 } }]);
    const response = await suppliersGet(new NextRequest("https://shop.example/api/admin/suppliers", { headers: cookie }));
    expect(response.status).toBe(200);
    const select = db.supplier.findMany.mock.calls[0][0].select;
    expect(select).not.toHaveProperty("offers");
    expect(JSON.stringify(select)).not.toContain("unitCostMinor");
  });

  it("denies support role and rejects cross-origin supplier creation", async () => {
    db.adminSession.findUnique.mockResolvedValue(session(UserRole.SUPPORT));
    const denied = await suppliersGet(new NextRequest("https://shop.example/api/admin/suppliers", { headers: cookie }));
    expect(denied.status).toBe(403);

    db.adminSession.findUnique.mockResolvedValue(session());
    const response = await suppliersPost(new NextRequest("https://shop.example/api/admin/suppliers", {
      method: "POST",
      headers: { ...cookie, origin: "https://attacker.example", "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme" }),
    }));
    expect(response.status).toBe(403);
    expect(db.supplier.create).not.toHaveBeenCalled();
  });

  it("validates supplier fields and audits a successful creation", async () => {
    const invalid = await suppliersPost(new NextRequest("https://shop.example/api/admin/suppliers", {
      method: "POST",
      headers: { ...cookie, origin: "https://shop.example", "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme", contactEmail: "bad", website: "javascript:alert(1)" }),
    }));
    expect(invalid.status).toBe(400);

    const created = { id: "s1", name: "Acme", contactEmail: "ops@acme.example", website: null, isActive: true, createdAt: new Date() };
    db.supplier.create.mockResolvedValue(created);
    db.$transaction.mockImplementation(async (fn) => fn({ supplier: { create: db.supplier.create }, auditLog: db.auditLog }));
    const response = await suppliersPost(new NextRequest("https://shop.example/api/admin/suppliers", {
      method: "POST",
      headers: { ...cookie, origin: "https://shop.example", "content-type": "application/json" },
      body: JSON.stringify({ name: " Acme ", contactEmail: " OPS@ACME.EXAMPLE " }),
    }));
    expect(response.status).toBe(201);
    expect(db.supplier.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { name: "Acme", contactEmail: "ops@acme.example", website: null },
    }));
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "supplier.created", metadata: { name: "Acme" } }),
    }));
  });
});

describe("private sourcing API", () => {
  it("denies support role and serializes private BigInt costs for authorized staff", async () => {
    db.adminSession.findUnique.mockResolvedValue(session(UserRole.SUPPORT));
    const denied = await offersGet(new NextRequest("https://shop.example/api/admin/supplier-offers", { headers: cookie }));
    expect(denied.status).toBe(403);
    expect(db.supplierOffer.findMany).not.toHaveBeenCalled();

    db.adminSession.findUnique.mockResolvedValue(session());
    db.supplierOffer.findMany.mockResolvedValue([{ id: "o1", unitCostMinor: BigInt(1234), currency: "BDT" }]);
    const response = await offersGet(new NextRequest("https://shop.example/api/admin/supplier-offers", { headers: cookie }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{ id: "o1", unitCostMinor: "1234" }] });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects invalid costs and records no cost in the audit metadata", async () => {
    const invalid = await offersPost(new NextRequest("https://shop.example/api/admin/supplier-offers", {
      method: "POST",
      headers: { ...cookie, origin: "https://shop.example", "content-type": "application/json" },
      body: JSON.stringify({ productId: "p1", supplierId: "s1", supplierSku: "SKU-1", unitCostMinor: "-1", currency: "BDT" }),
    }));
    expect(invalid.status).toBe(400);

    db.product.findUnique.mockResolvedValue({ id: "p1" });
    db.supplier.findUnique.mockResolvedValue({ id: "s1", isActive: true });
    db.supplierOffer.create.mockResolvedValue({
      id: "o1", productId: "p1", supplierId: "s1", supplierSku: "SKU-1",
      unitCostMinor: BigInt(1234), currency: "BDT", estimatedLeadTimeDays: 4, createdAt: new Date(),
    });
    db.$transaction.mockImplementation(async (fn) => fn({
      product: { findUnique: db.product.findUnique },
      supplier: { findUnique: db.supplier.findUnique },
      supplierOffer: { create: db.supplierOffer.create },
      auditLog: db.auditLog,
    }));
    const response = await offersPost(new NextRequest("https://shop.example/api/admin/supplier-offers", {
      method: "POST",
      headers: { ...cookie, origin: "https://shop.example", "content-type": "application/json" },
      body: JSON.stringify({ productId: "p1", supplierId: "s1", supplierSku: "SKU-1", unitCostMinor: "1234", currency: "BDT", estimatedLeadTimeDays: 4 }),
    }));
    expect(response.status).toBe(201);
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "supplier_offer.created", metadata: { productId: "p1", supplierId: "s1", currency: "BDT" } }),
    }));
    expect(JSON.stringify(db.auditLog.create.mock.calls[0][0].data)).not.toContain("1234");
  });
});
