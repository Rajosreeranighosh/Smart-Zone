/**
 * Production catalogue domain types.
 *
 * These types are intentionally separate from the demo Product type in
 * products.ts. Public API responses must never expose SupplierOffer.
 */

export type CurrencyCode = "BDT" | "USD";

export type Money = {
  /** Integer minor units: poisha for BDT and cents for USD. */
  amountMinor: number;
  currency: CurrencyCode;
};

export type ProductStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

export type InventoryPolicy = "TRACK_QUANTITY" | "CONTINUE_SELLING" | "PREORDER";

export type ProductImage = {
  id: string;
  url: string;
  altText: string;
  position: number;
};

export type ProductVariant = {
  id: string;
  sku: string;
  name: string;
  attributes: Record<string, string>;
  priceOverrides?: Money[];
  inventoryQuantity?: number;
  isActive: boolean;
};

export type ProductRecord = {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  sku: string;
  status: ProductStatus;
  prices: Money[];
  images: ProductImage[];
  variants: ProductVariant[];
  inventoryPolicy: InventoryPolicy;
  createdAt: string;
  updatedAt: string;
};

/**
 * Supplier pricing is private operational data. Keep it out of public product
 * DTOs, storefront components, and unauthenticated API responses.
 */
export type SupplierOffer = {
  id: string;
  productId: string;
  supplierId: string;
  supplierSku: string;
  unitCost: Money;
  estimatedLeadTimeDays?: number;
  lastVerifiedAt?: string;
};

export function isValidMoney(value: Money): boolean {
  return (
    Number.isSafeInteger(value.amountMinor) &&
    value.amountMinor >= 0 &&
    (value.currency === "BDT" || value.currency === "USD")
  );
}

export function formatMoney(value: Money, locale?: string): string {
  const fractionDigits = 2;
  const amount = value.amountMinor / 100;
  const currencyLocale =
    locale ?? (value.currency === "BDT" ? "en-BD" : "en-US");

  return new Intl.NumberFormat(currencyLocale, {
    style: "currency",
    currency: value.currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(amount);
}
