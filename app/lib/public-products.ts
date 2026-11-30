import { Prisma } from "@prisma/client";
import { prisma } from "@/app/lib/prisma";

export type PublicProductQuery = {
  q?: string;
  category?: string;
};

/**
 * Public catalogue boundary. Keep this select explicit: supplier offers,
 * supplier identities, inventory internals, audit logs and user data are
 * deliberately unavailable to storefront callers.
 */
export async function listPublishedProducts({ q = "", category = "All" }: PublicProductQuery = {}) {
  const search = q.trim();
  const where: Prisma.ProductWhereInput = {
    status: "PUBLISHED",
    ...(category !== "All" ? { category } : {}),
    ...(search ? {
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        { description: { contains: search, mode: "insensitive" } },
        { category: { contains: search, mode: "insensitive" } },
      ],
    } : {}),
  };

  const records = await prisma.product.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: {
      id: true,
      slug: true,
      name: true,
      description: true,
      category: true,
      prices: {
        orderBy: { currency: "asc" },
        select: { currency: true, amount: true },
      },
      images: {
        orderBy: { position: "asc" },
        select: { id: true, url: true, altText: true, position: true },
      },
    },
  });

  return records.map((product) => ({
    id: product.id,
    slug: product.slug,
    name: product.name,
    description: product.description,
    category: product.category,
    prices: product.prices.map((price) => ({
      currency: price.currency,
      // BigInt is not JSON serializable. Keep exact minor units as a string.
      amountMinor: price.amount.toString(),
    })),
    images: product.images,
  }));
}
