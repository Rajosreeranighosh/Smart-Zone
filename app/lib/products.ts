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

export const categories = ["All", "Electronics", "Fashion", "Home & Living", "Beauty", "Sports", "Books", "Toys & Games", "Automotive", "Groceries", "Baby & Kids", "Office", "Outdoor", "Pet Supplies", "Jewelry"];

export const products: Product[] = [
  { id: 1, slug: "studio-wireless-headphones", name: "Studio Wireless Headphones", category: "Electronics", usd: 39.9, bdt: 4690, tag: "Bestseller", icon: "🎧", tone: "lavender", description: "Enjoy your playlists, podcasts and calls with a comfortable everyday audio companion.", features: ["Comfort-focused everyday design", "Wireless listening convenience", "A practical pick for work and travel"] },
  { id: 2, slug: "everyday-carry-backpack", name: "Everyday Carry Backpack", category: "Fashion", usd: 28.5, bdt: 3350, tag: "Popular", icon: "🎒", tone: "peach", description: "A versatile everyday bag for commutes, campus days and weekend plans.", features: ["Useful everyday storage", "Versatile casual styling", "Designed for daily routines"] },
  { id: 3, slug: "minimal-ceramic-table-set", name: "Minimal Ceramic Table Set", category: "Home & Living", usd: 24, bdt: 2820, tag: "New", icon: "🏺", tone: "mint", description: "Bring a calm, minimal touch to your table with this homeware-inspired set.", features: ["Minimal contemporary look", "A thoughtful home refresh", "Suitable for everyday styling"] },
  { id: 4, slug: "daily-glow-skincare-kit", name: "Daily Glow Skincare Kit", category: "Beauty", usd: 19.9, bdt: 2340, tag: "Trending", icon: "🧴", tone: "rose", description: "A sample beauty bundle concept for building a simple daily self-care routine.", features: ["Easy-to-organize kit format", "A self-care gift idea", "Check ingredients and suitability before purchase"] },
  { id: 5, slug: "smart-fitness-watch", name: "Smart Fitness Watch", category: "Electronics", usd: 54, bdt: 6350, tag: "Top rated", icon: "⌚", tone: "blue", description: "A smart accessory concept for keeping your daily activity and schedule close at hand.", features: ["Everyday wearable style", "Convenient wrist-based access", "Check device compatibility before purchase"] },
  { id: 6, slug: "active-move-training-shoes", name: "Active Move Training Shoes", category: "Sports", usd: 46.5, bdt: 5470, tag: "Popular", icon: "👟", tone: "yellow", description: "A versatile athletic footwear pick for active days and casual outfits.", features: ["Sport-inspired everyday styling", "Versatile casual use", "Choose the correct size before ordering"] },
  { id: 7, slug: "soft-knit-everyday-tote", name: "Soft Knit Everyday Tote", category: "Fashion", usd: 22, bdt: 2590, tag: "New", icon: "👜", tone: "peach", description: "A relaxed tote-bag concept that pairs easily with everyday looks.", features: ["Simple versatile styling", "Easy everyday carry concept", "Pairs with casual outfits"] },
  { id: 8, slug: "warm-ambient-desk-lamp", name: "Warm Ambient Desk Lamp", category: "Home & Living", usd: 31.5, bdt: 3700, tag: "Staff pick", icon: "💡", tone: "lavender", description: "Add a warm accent to a desk, bedside table or reading corner.", features: ["Ambient lighting concept", "Works with a range of room styles", "Check voltage and plug type for your region"] }
  ,
  { id: 9, slug: "creative-journal-set", name: "Creative Journal Set", category: "Books", usd: 14.5, bdt: 1710, tag: "New", icon: "📚", tone: "mint", description: "A stationery and journaling bundle concept for notes, plans and creative ideas.", features: ["For notes and everyday planning", "Creative gift idea", "Sample catalogue listing"] },
  { id: 10, slug: "building-block-play-kit", name: "Building Block Play Kit", category: "Toys & Games", usd: 26, bdt: 3060, tag: "Family pick", icon: "🧩", tone: "yellow", description: "A playful building set concept for family game time and creative play.", features: ["Encourages creative play", "Family activity idea", "Check recommended age before purchase"] },
  { id: 11, slug: "car-care-essentials", name: "Car Care Essentials", category: "Automotive", usd: 18.5, bdt: 2180, tag: "Useful find", icon: "🚗", tone: "blue", description: "A sample automotive accessories listing for everyday vehicle care.", features: ["Everyday car-care category", "Practical accessory bundle concept", "Check vehicle compatibility"] },
  { id: 12, slug: "pantry-storage-jars", name: "Pantry Storage Jars", category: "Groceries", usd: 16, bdt: 1880, tag: "Home pick", icon: "🥫", tone: "peach", description: "Reusable pantry organization containers for a tidy kitchen setup.", features: ["Kitchen organization idea", "Reusable storage concept", "Confirm material and capacity in final listing"] },
  { id: 13, slug: "kids-school-day-set", name: "Kids School Day Set", category: "Baby & Kids", usd: 21, bdt: 2470, tag: "Popular", icon: "🧸", tone: "rose", description: "A sample school-day accessories bundle for younger shoppers.", features: ["Everyday school essentials concept", "Giftable bundle", "Check age and product safety details"] },
  { id: 14, slug: "desk-organizer-kit", name: "Desk Organizer Kit", category: "Office", usd: 17.9, bdt: 2110, tag: "Staff pick", icon: "🗂️", tone: "lavender", description: "A simple desk organization set concept for home and office workspaces.", features: ["Keeps desk essentials together", "Suitable for home or office setups", "Sample catalogue listing"] },
  { id: 15, slug: "weekend-outdoor-bottle", name: "Weekend Outdoor Bottle", category: "Outdoor", usd: 15.9, bdt: 1870, tag: "Adventure", icon: "🏕️", tone: "mint", description: "A reusable bottle concept for day trips, walks and outdoor activities.", features: ["Outdoor lifestyle accessory", "Reusable everyday concept", "Check capacity and material before purchase"] },
  { id: 16, slug: "pet-comfort-bed", name: "Pet Comfort Bed", category: "Pet Supplies", usd: 32, bdt: 3760, tag: "Pet favourite", icon: "🐾", tone: "peach", description: "A soft pet resting accessory concept for a comfortable home corner.", features: ["Pet comfort category", "Home-friendly design concept", "Check pet size and material details"] },
  { id: 17, slug: "everyday-charm-bracelet", name: "Everyday Charm Bracelet", category: "Jewelry", usd: 12.9, bdt: 1520, tag: "Gift idea", icon: "💎", tone: "rose", description: "A simple jewelry gift idea for everyday outfits and special occasions.", features: ["Versatile accessory style", "Giftable catalogue item", "Confirm material and dimensions in final listing"] }
];

export function getProduct(slug: string) {
  return products.find((product) => product.slug === slug);
}

export function formatPrice(product: Product, market: "BD" | "INTL") {
  return market === "BD"
    ? "৳" + product.bdt.toLocaleString("en-BD")
    : "$" + product.usd.toFixed(2);
}
