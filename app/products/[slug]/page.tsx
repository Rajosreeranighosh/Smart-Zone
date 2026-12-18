import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "../../lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function ProductDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  let product;
  try {
    product = await prisma.product.findFirst({
      where: { slug, status: "PUBLISHED" },
      select: {
        slug: true, name: true, category: true, description: true,
        prices: { orderBy: { currency: "asc" }, select: { currency: true, amount: true } },
        images: { orderBy: { position: "asc" }, select: { id: true, url: true, altText: true } },
      },
    });
  } catch {
    return (
      <main className="detail-page">
        <header className="site-header detail-header"><Link className="brand" href="/">smart<span>zone</span><i>.</i></Link></header>
        <section className="empty-state" role="alert">
          <h1>Product temporarily unavailable</h1>
          <p>We’re having trouble connecting to the catalogue. Please try again in a moment.</p>
          <Link className="primary-button" href={`/products/${encodeURIComponent(slug)}`}>Try again <span>↻</span></Link>
          <p><Link href="/">Return to SMART ZONE</Link></p>
        </section>
      </main>
    );
  }
  if (!product) notFound();

  const formatPrice = (currency: "BDT" | "USD") => {
    const price = product.prices.find((item) => item.currency === currency);
    if (!price) return "Price unavailable";
    return new Intl.NumberFormat(currency === "BDT" ? "en-BD" : "en-US", {
      style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(Number(price.amount) / 100);
  };

  return (
    <main className="detail-page">
      <header className="site-header detail-header">
        <Link className="brand" href="/">smart<span>zone</span><i>.</i></Link>
        <nav><Link href="/#shop">Shop</Link><Link href="/#categories">Categories</Link></nav>
        <Link className="cart-button" href="/#shop">Continue shopping ↗</Link>
      </header>
      <div className="detail-breadcrumb"><Link href="/">Home</Link><span>/</span><Link href="/#categories">{product.category}</Link><span>/</span><strong>{product.name}</strong></div>
      <section className="product-detail">
        <div className="detail-art product-art mint">
          {product.images[0] ? <img src={product.images[0].url} alt={product.images[0].altText || product.name} style={{width:"100%",height:"100%",objectFit:"contain"}}/> : <span className="detail-emoji" aria-hidden="true">✦</span>}
        </div>
        <div className="detail-copy">
          <p className="eyebrow">{product.category.toUpperCase()}</p>
          <h1>{product.name}</h1>
          <p className="detail-price"><span>{formatPrice("BDT")}</span><small> · {formatPrice("USD")}</small></p>
          <p className="detail-description">{product.description}</p>
          <div className="detail-notice">Availability, final prices, shipping fees and checkout will be confirmed when ordering is enabled.</div>
          <Link className="primary-button" href="/#shop">Back to shopping <span>↗</span></Link>
        </div>
      </section>
      <footer><Link className="brand footer-brand" href="/">smart<span>zone</span><i>.</i></Link><p>Discover more. Shop smarter.</p><span>© {new Date().getFullYear()} SMART ZONE</span></footer>
    </main>
  );
}
