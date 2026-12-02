"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";

type PublicProduct = {
  id: string;
  slug: string;
  name: string;
  category: string;
  description: string;
  prices: { currency: "BDT" | "USD"; amountMinor: string }[];
  images: { id: string; url: string; altText: string | null }[];
};

function priceFor(product: PublicProduct, market: "BD" | "INTL") {
  const currency = market === "BD" ? "BDT" : "USD";
  const price = product.prices.find((item) => item.currency === currency);
  if (!price) return market === "BD" ? "Price unavailable" : "Price unavailable";
  const amount = Number(price.amountMinor) / 100;
  return new Intl.NumberFormat(market === "BD" ? "en-BD" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(amount);
}

export default function HomePage() {
  const [category, setCategory] = useState("All");
  const [search, setSearch] = useState("");
  const [market, setMarket] = useState<"BD" | "INTL">("BD");
  const [cart, setCart] = useState(0);
  const [notice, setNotice] = useState("");
  const [products, setProducts] = useState<PublicProduct[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setLoadError("");
      const params = new URLSearchParams();
      if (search.trim()) params.set("q", search.trim());
      if (category !== "All") params.set("category", category);
      try {
        const response = await fetch("/api/products?" + params.toString(), {
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw new Error("Catalogue request failed.");
        const result = await response.json() as { data?: PublicProduct[]; categories?: string[] };
        setProducts(Array.isArray(result.data) ? result.data : []);
        setCategories(Array.isArray(result.categories) ? result.categories : []);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setLoadError("We couldn’t load the catalogue. Please try again.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [category, search, retry]);

  const visible = useMemo(() => products, [products]);
  return <main>
    <div className="announcement">A little something for every kind of you <span>✦</span> Discover SMART ZONE</div>
    <header className="site-header"><Link className="brand" href="/">smart<span>zone</span><i>.</i></Link><nav><a href="#shop">Shop</a><a href="#categories">Categories</a><a href="#why-us">Why Smart Zone</a></nav><div className="header-actions"><label className="market-select"><span className="sr-only">Shopping market</span><select value={market} onChange={e=>setMarket(e.target.value as "BD"|"INTL")}><option value="BD">Bangladesh · BDT</option><option value="INTL">International · USD</option></select></label><button className="cart-button" onClick={()=>setNotice("Your cart has "+cart+" item"+(cart===1?"":"s")+" (preview only).")}>♧ Cart <b>{cart}</b></button></div></header>
    <section className="hero"><div className="hero-copy"><p className="eyebrow"><span className="eyebrow-dot"/> THE WORLD, IN ONE PLACE</p><h1>Good finds.<br/><em>Great feelings.</em></h1><p className="hero-description">From everyday essentials to little things you didn’t know you needed. Find your next favourite at SMART ZONE.</p><a className="primary-button" href="#shop">Explore the collection <span>↗</span></a><div className="hero-proof"><div className="proof-avatars"><span>☺</span><span>✿</span><span>◉</span></div><p><strong>One destination.</strong><br/>Endless things to love.</p></div></div><div className="hero-art" aria-label="Shopping collection illustration"><div className="art-orbit orbit-one"/><div className="art-orbit orbit-two"/><div className="art-sun">✳</div><div className="card-main"><span>✦</span><strong>Find<br/>your<br/><i>happy.</i></strong><small>THE SMART WAY TO SHOP</small></div><div className="floating-item item-bag">🛍️</div><div className="floating-item item-spark">✧</div><div className="floating-item item-box">📦</div><div className="art-caption">A world of possibilities ↗</div></div></section>
    <section className="benefits" id="why-us"><div><span>✦</span><p><strong>Curated discoveries</strong><small>Something for every day</small></p></div><div><span>◎</span><p><strong>Shopping made simple</strong><small>Easy browsing, easy buying</small></p></div><div><span>↗</span><p><strong>Local & global</strong><small>Shopping across borders</small></p></div></section>
    <section className="shop-section" id="shop"><div className="section-heading"><div><p className="eyebrow">THE GOOD STUFF</p><h2>Little things. <em>Big joy.</em></h2><p className="section-subtitle">A few favourites to get you started. There’s plenty more to explore.</p></div><div className="search-wrap"><span>⌕</span><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search the store..." aria-label="Search products"/></div></div>
    <div className="category-row" id="categories" aria-label="Filter by category">{["All", ...categories].map(c=><button key={c} className={category===c?"category-chip active":"category-chip"} onClick={()=>setCategory(c)}>{c}</button>)}</div>
    {loading && <div className="empty-state" role="status"><h3>Loading the collection…</h3></div>}
    {!loading && loadError && <div className="empty-state" role="alert"><h3>Catalogue unavailable</h3><p>{loadError}</p><button onClick={()=>setRetry(value=>value+1)}>Try again</button></div>}
    {!loading && !loadError && <div className="product-grid">{visible.map(p=><article className="product-card" key={p.id}><div className="product-art mint"><Link className="product-emoji" href={"/products/"+encodeURIComponent(p.slug)} aria-label={"View "+p.name}>{p.images[0] ? <img src={p.images[0].url} alt={p.images[0].altText || p.name} loading="lazy" style={{width:"100%",height:"100%",objectFit:"contain"}}/> : "✦"}</Link><button className="heart-button" aria-label={"Save "+p.name} onClick={()=>setNotice("Wishlist is coming soon.")}>♡</button></div><div className="product-info"><p className="product-category">{p.category}</p><h3><Link href={"/products/"+encodeURIComponent(p.slug)}>{p.name}</Link></h3><div className="product-bottom"><strong>{priceFor(p,market)}</strong><button aria-label={"Add "+p.name+" to cart"} onClick={()=>{setCart(n=>n+1);setNotice(p.name+" added to your preview cart.");}}>＋</button></div></div></article>)}</div>}
    {!loading && !loadError && visible.length===0 && <div className="empty-state"><span>⌕</span><h3>No published products yet</h3><p>Check back soon for new discoveries.</p></div>}
    <p className="demo-note">Only published products are shown. Availability and delivery details are confirmed at checkout.</p></section>
    <section className="bottom-banner"><div><p className="eyebrow">YOUR NEXT GOOD FIND IS HERE</p><h2>Make room for <em>more.</em></h2><p>Explore a growing collection made for curious shoppers everywhere.</p></div><a className="light-button" href="#shop">Find your favourite ↗</a><div className="banner-decoration">✳</div></section>
    <footer><a className="brand footer-brand" href="#">smart<span>zone</span><i>.</i></a><p>Discover more. Shop smarter.</p><span>© {new Date().getFullYear()} SMART ZONE</span></footer>
    {notice && <div className="toast" role="status">{notice}<button onClick={()=>setNotice("")} aria-label="Dismiss notification"> ×</button></div>}
  </main>;
}
