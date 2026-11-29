export type Product = {
  id: number;
  slug: string;
  name: string;
  category: string;
  usd: number;
  bdt: number;
  tag: string;
  icon: string;
  tone: string;
  description: string;
  features: string[];
};

export const categories = ["All", "Electronics", "Fashion", "Home & Living", "Beauty", "Sports"];

export const products: Product[] = [
  { id: 1, slug: "studio-wireless-headphones", name: "Studio Wireless Headphones", category: "Electronics", usd: 39.9, bdt: 4690, tag: "Bestseller", icon: "🎧", tone: "lavender", description: "Enjoy your playlists, podcasts and calls with a comfortable everyday audio companion.", features: ["Comfort-focused everyday design", "Wireless listening convenience", "A practical pick for work and travel"] },
  { id: 2, slug: "everyday-carry-backpack", name: "Everyday Carry Backpack", category: "Fashion", usd: 28.5, bdt: 3350, tag: "Popular", icon: "🎒", tone: "peach", description: "A versatile everyday bag for commutes, campus days and weekend plans.", features: ["Useful everyday storage", "Versatile casual styling", "Designed for daily routines"] },
  { id: 3, slug: "minimal-ceramic-table-set", name: "Minimal Ceramic Table Set", category: "Home & Living", usd: 24, bdt: 2820, tag: "New", icon: "🏺", tone: "mint", description: "Bring a calm, minimal touch to your table with this homeware-inspired set.", features: ["Minimal contemporary look", "A thoughtful home refresh", "Suitable for everyday styling"] },
  { id: 4, slug: "daily-glow-skincare-kit", name: "Daily Glow Skincare Kit", category: "Beauty", usd: 19.9, bdt: 2340, tag: "Trending", icon: "🧴", tone: "rose", description: "A sample beauty bundle concept for building a simple daily self-care routine.", features: ["Easy-to-organize kit format", "A self-care gift idea", "Check ingredients and suitability before purchase"] },
  { id: 5, slug: "smart-fitness-watch", name: "Smart Fitness Watch", category: "Electronics", usd: 54, bdt: 6350, tag: "Top rated", icon: "⌚", tone: "blue", description: "A smart accessory concept for keeping your daily activity and schedule close at hand.", features: ["Everyday wearable style", "Convenient wrist-based access", "Check device compatibility before purchase"] },
  { id: 6, slug: "active-move-training-shoes", name: "Active Move Training Shoes", category: "Sports", usd: 46.5, bdt: 5470, tag: "Popular", icon: "👟", tone: "yellow", description: "A versatile athletic footwear pick for active days and casual outfits.", features: ["Sport-inspired everyday styling", "Versatile casual use", "Choose the correct size before ordering"] },
  { id: 7, slug: "soft-knit-everyday-tote", name: "Soft Knit Everyday Tote", category: "Fashion", usd: 22, bdt: 2590, tag: "New", icon: "👜", tone: "peach", description: "A relaxed tote-bag concept that pairs easily with everyday looks.", features: ["Simple versatile styling", "Easy everyday carry concept", "Pairs with casual outfits"] },
  { id: 8, slug: "warm-ambient-desk-lamp", name: "Warm Ambient Desk Lamp", category: "Home & Living", usd: 31.5, bdt: 3700, tag: "Staff pick", icon: "💡", tone: "lavender", description: "Add a warm accent to a desk, bedside table or reading corner.", features: ["Ambient lighting concept", "Works with a range of room styles", "Check voltage and plug type for your region"] }
];

export function getProduct(slug: string) {
  return products.find((product) => product.slug === slug);
}

export function formatPrice(product: Product, market: "BD" | "INTL") {
  return market === "BD"
    ? "৳" + product.bdt.toLocaleString("en-BD")
    : "$" + product.usd.toFixed(2);
}
