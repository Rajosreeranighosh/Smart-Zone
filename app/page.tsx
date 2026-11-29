"use client";

import { useMemo, useState } from "react";

type Product = { id: number; name: string; category: string; usd: number; bdt: number; tag: string; icon: string; tone: string };
const categories = ["All", "Electronics", "Fashion", "Home & Living", "Beauty", "Sports"];
const products: Product[] = [
  {id:1,name:"Studio Wireless Headphones",category:"Electronics",usd:39.9,bdt:4690,tag:"Bestseller",icon:"🎧",tone:"lavender"},
  {id:2,name:"Everyday Carry Backpack",category:"Fashion",usd:28.5,bdt:3350,tag:"Popular",icon:"🎒",tone:"peach"},
  {id:3,name:"Minimal Ceramic Table Set",category:"Home & Living",usd:24,bdt:2820,tag:"New",icon:"🏺",tone:"mint"},
  {id:4,name:"Daily Glow Skincare Kit",category:"Beauty",usd:19.9,bdt:2340,tag:"Trending",icon:"🧴",tone:"rose"},
  {id:5,name:"Smart Fitness Watch",category:"Electronics",usd:54,bdt:6350,tag:"Top rated",icon:"⌚",tone:"blue"},
  {id:6,name:"Active Move Training Shoes",category:"Sports",usd:46.5,bdt:5470,tag:"Popular",icon:"👟",tone:"yellow"},
  {id:7,name:"Soft Knit Everyday Tote",category:"Fashion",usd:22,bdt:2590,tag:"New",icon:"👜",tone:"peach"},
  {id:8,name:"Warm Ambient Desk Lamp",category:"Home & Living",usd:31.5,bdt:3700,tag:"Staff pick",icon:"💡",tone:"lavender"}
];

export default function HomePage() {
  const [category,setCategory] = useState("All");
  const [search,setSearch] = useState("");
  const [market,setMarket] = useState<"BD"|"INTL">("BD");
  const [cart,setCart] = useState(0);
  const [notice,setNotice] = useState("");
  const visible = useMemo(() => products.filter(p => (category==="All" || p.category===category) && (p.name+" "+p.category).toLowerCase().includes(search.trim().toLowerCase())),[category,search]);
  return <main>
    <div className="announcement">A little something for every kind of you <span>✦</span> Discover SMART ZONE</div>
    <header className="site-header"><a className="brand" href="#">smart<span>zone</span><i>.</i></a><nav><a href="#shop">Shop</a><a href="#categories">Categories</a><a href="#why-us">Why Smart Zone</a></nav><div className="header-actions"><label className="market-select"><span className="sr-only">Shopping market</span><select value={market} onChange={e=>setMarket(e.target.value as "BD"|"INTL")}><option value="BD">Bangladesh · BDT</option><option value="INTL">International · USD</option></select></label><button className="cart-button" onClick={()=>setNotice("Your cart has "+cart+" item"+(cart===1?"":"s")+" (preview only).")}>♧ Cart <b>{cart}</b></button></div></header>
    <section className="hero"><div className="hero-copy"><p className="eyebrow"><span className="eyebrow-dot"/> THE WORLD, IN ONE PLACE</p><h1>Good finds.<br/><em>Great feelings.</em></h1><p className="hero-description">From everyday essentials to little things you didn’t know you needed. Find your next favourite at SMART ZONE.</p><a className="primary-button" href="#shop">Explore the collection <span>↗</span></a><div className="hero-proof"><div className="proof-avatars"><span>☺</span><span>✿</span><span>◉</span></div><p><strong>One destination.</strong><br/>Endless things to love.</p></div></div><div className="hero-art" aria-label="Shopping collection illustration"><div className="art-orbit orbit-one"/><div className="art-orbit orbit-two"/><div className="art-sun">✳</div><div className="card-main"><span>✦</span><strong>Find<br/>your<br/><i>happy.</i></strong><small>THE SMART WAY TO SHOP</small></div><div className="floating-item item-bag">🛍️</div><div className="floating-item item-spark">✧</div><div className="floating-item item-box">📦</div><div className="art-caption">A world of possibilities ↗</div></div></section>
    <section className="benefits" id="why-us"><div><span>✦</span><p><strong>Curated discoveries</strong><small>Something for every day</small></p></div><div><span>◎</span><p><strong>Shopping made simple</strong><small>Easy browsing, easy buying</small></p></div><div><span>↗</span><p><strong>Local & global</strong><small>Shopping across borders</small></p></div></section>
    <section className="shop-section" id="shop"><div className="section-heading"><div><p className="eyebrow">THE GOOD STUFF</p><h2>Little things. <em>Big joy.</em></h2><p className="section-subtitle">A few favourites to get you started. There’s plenty more to explore.</p></div><div className="search-wrap"><span>⌕</span><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search the store..." aria-label="Search products"/></div></div>
    <div className="category-row" id="categories" aria-label="Filter by category">{categories.map(c=><button key={c} className={category===c?"category-chip active":"category-chip"} onClick={()=>setCategory(c)}>{c}</button>)}</div>
    <div className="product-grid">{visible.map(p=><article className="product-card" key={p.id}><div className={"product-art "+p.tone}><span className="product-tag">{p.tag}</span><span className="product-emoji" aria-hidden="true">{p.icon}</span><button className="heart-button" aria-label={"Save "+p.name} onClick={()=>setNotice("Wishlist is coming soon.")}>♡</button></div><div className="product-info"><p className="product-category">{p.category}</p><h3>{p.name}</h3><div className="product-bottom"><strong>{market==="BD"?"৳"+p.bdt.toLocaleString("en-BD"):"$"+p.usd.toFixed(2)}</strong><button aria-label={"Add "+p.name+" to cart"} onClick={()=>{setCart(n=>n+1);setNotice(p.name+" added to your preview cart.");}}>＋</button></div></div></article>)}</div>
    {visible.length===0 && <div className="empty-state"><span>⌕</span><h3>No finds just yet</h3><p>Try another search or choose a different category.</p><button onClick={()=>{setSearch("");setCategory("All");}}>Show all products</button></div>}<p className="demo-note">Sample products and prices are for the initial storefront preview only.</p></section>
    <section className="bottom-banner"><div><p className="eyebrow">YOUR NEXT GOOD FIND IS HERE</p><h2>Make room for <em>more.</em></h2><p>Explore a growing collection made for curious shoppers everywhere.</p></div><a className="light-button" href="#shop">Find your favourite ↗</a><div className="banner-decoration">✳</div></section>
    <footer><a className="brand footer-brand" href="#">smart<span>zone</span><i>.</i></a><p>Discover more. Shop smarter.</p><span>© {new Date().getFullYear()} SMART ZONE</span></footer>
    {notice && <div className="toast" role="status">{notice}<button onClick={()=>setNotice("")} aria-label="Dismiss notification"> ×</button></div>}
  </main>;
}
