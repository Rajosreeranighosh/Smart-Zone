import Link from "next/link";
import { notFound } from "next/navigation";
import { formatPrice, getProduct, products } from "../../lib/products";

export function generateStaticParams() {
  return products.map((product) => ({ slug: product.slug }));
}

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = getProduct(slug);
  if (!product) notFound();

  return (
    <main className="detail-page">
      <header className="site-header detail-header">
        <Link className="brand" href="/">smart<span>zone</span><i>.</i></Link>
        <nav><Link href="/#shop">Shop</Link><Link href="/#categories">Categories</Link></nav>
        <Link className="cart-button" href="/#shop">Continue shopping ↗</Link>
      </header>
      <div className="detail-breadcrumb"><Link href="/">Home</Link><span>/</span><Link href="/#categories">{product.category}</Link><span>/</span><strong>{product.name}</strong></div>
      <section className="product-detail">
        <div className={"detail-art product-art "+product.tone}><span className="product-tag">{product.tag}</span><span className="detail-emoji" aria-hidden="true">{product.icon}</span></div>
        <div className="detail-copy">
          <p className="eyebrow">{product.category.toUpperCase()}</p>
          <h1>{product.name}</h1>
          <p className="detail-price"><span>{formatPrice(product,"BD")}</span><small> · {formatPrice(product,"INTL")}</small></p>
          <p className="detail-description">{product.description}</p>
          <h2>Product highlights</h2>
          <ul>{product.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
          <div className="detail-notice">This is a catalogue preview. Product availability, final prices, shipping fees and checkout will be confirmed when the live store is connected.</div>
          <Link className="primary-button" href="/#shop">Back to shopping <span>↗</span></Link>
        </div>
      </section>
      <footer><Link className="brand footer-brand" href="/">smart<span>zone</span><i>.</i></Link><p>Discover more. Shop smarter.</p><span>© {new Date().getFullYear()} SMART ZONE</span></footer>
    </main>
  );
}
