"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

type AdminUser = { id: string; email: string; name: string; role: "ADMIN" | "CATALOG_MANAGER" | "CUSTOMER" };
type Product = {
  id: string; name: string; slug: string; category: string; status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  prices: { currency: "BDT" | "USD"; amountMinor: string }[]; updatedAt: string;
};
type AuditEntry = {
  id: string; action: string; entityType: string; entityId: string | null;
  createdAt: string; ipAddress: string | null;
  actor: { name: string; email: string } | null;
};

async function readJson(response: Response) {
  return response.json().catch(() => ({})) as Promise<Record<string, unknown>>;
}

export default function AdminPage() {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"products" | "audit">("products");
  const [products, setProducts] = useState<Product[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({ name: "", slug: "", category: "Electronics", description: "", amount: "", currency: "BDT" as "BDT" | "USD" });

  const loadProducts = useCallback(async () => {
    const response = await fetch("/api/admin/products", { cache: "no-store" });
    const body = await readJson(response);
    if (!response.ok) throw new Error(String(body.error ?? "Could not load products."));
    setProducts((body.data as Product[]) ?? []);
  }, []);

  const loadAudit = useCallback(async () => {
    const response = await fetch("/api/admin/audit-logs?limit=50", { cache: "no-store" });
    const body = await readJson(response);
    if (!response.ok) throw new Error(String(body.error ?? "Could not load audit records."));
    setAudit((body.data as AuditEntry[]) ?? []);
  }, []);

  const checkSession = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/auth/me", { cache: "no-store" });
      const body = await readJson(response);
      if (response.ok) setUser(body.user as AdminUser);
    } catch {
      setError("Unable to contact the admin service. Please refresh and try again.");
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => { void checkSession(); }, [checkSession]);
  useEffect(() => {
    if (!user) return;
    void loadProducts().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load products."));
    if (user.role === "ADMIN") void loadAudit().catch(() => undefined);
  }, [user, loadProducts, loadAudit]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error(String(body.error ?? "Login failed."));
      const sessionResponse = await fetch("/api/admin/auth/me", { cache: "no-store" });
      const sessionBody = await readJson(sessionResponse);
      if (!sessionResponse.ok) throw new Error("Signed in, but the session could not be loaded.");
      setUser(sessionBody.user as AdminUser); setPassword("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Login failed.");
    } finally { setBusy(false); }
  }

  async function logout() {
    setBusy(true);
    try {
      await fetch("/api/admin/auth/logout", { method: "POST" });
      setUser(null); setProducts([]); setAudit([]);
    } finally { setBusy(false); }
  }

  async function createProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    const amountMinor = Math.round(Number(form.amount) * 100);
    if (!Number.isFinite(amountMinor) || amountMinor < 0 || !Number.isSafeInteger(amountMinor)) {
      setError("Enter a valid non-negative price with up to two decimal places."); setBusy(false); return;
    }
    try {
      const response = await fetch("/api/admin/products", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.name, slug: form.slug || form.name, category: form.category, description: form.description, amountMinor, currency: form.currency }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error(String(body.error ?? "Could not create product."));
      setNotice("Product saved as a draft."); setForm({ name: "", slug: "", category: "Electronics", description: "", amount: "", currency: "BDT" });
      await loadProducts();
      if (user?.role === "ADMIN") await loadAudit();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create product.");
    } finally { setBusy(false); }
  }

  async function changeStatus(product: Product, status: Product["status"]) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/products/${encodeURIComponent(product.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error(String(body.error ?? "Could not update product."));
      setNotice(`“${product.name}” updated to ${status.toLowerCase()}.`);
      await loadProducts();
      if (user?.role === "ADMIN") await loadAudit();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update product.");
    } finally { setBusy(false); }
  }

  if (checking) return <main className="admin-shell"><div className="admin-loading">Loading secure workspace…</div></main>;

  if (!user) return (
    <main className="admin-shell admin-login-shell">
      <Link className="admin-brand" href="/">SMART <span>ZONE</span></Link>
      <form className="admin-login-card" onSubmit={login}>
        <p className="admin-kicker">SECURE WORKSPACE</p>
        <h1>Admin sign in</h1>
        <p className="admin-muted">Sign in with your SMART ZONE staff account.</p>
        {error && <p className="admin-error" role="alert">{error}</p>}
        <label>Email address<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        <button className="admin-primary" disabled={busy}>{busy ? "Signing in…" : "Sign in securely"} <span>→</span></button>
        <Link className="admin-back-link" href="/">← Back to storefront</Link>
      </form>
      <p className="admin-footnote">Protected by server-side sessions and role-based access.</p>
    </main>
  );

  return (
    <main className="admin-shell">
      <header className="admin-topbar">
        <Link className="admin-brand" href="/">SMART <span>ZONE</span><small>ADMIN</small></Link>
        <div className="admin-account"><div><strong>{user.name}</strong><small>{user.role.replace("_", " ")}</small></div><button onClick={logout} disabled={busy}>Sign out</button></div>
      </header>
      <div className="admin-content">
        <div className="admin-welcome"><div><p className="admin-kicker">CONTROL CENTER</p><h1>Good to see you, {user.name.split(" ")[0]}.</h1><p className="admin-muted">Manage your catalogue and keep operations moving.</p></div><Link href="/" className="admin-store-link">View storefront ↗</Link></div>
        {error && <p className="admin-error" role="alert">{error}</p>}
        {notice && <p className="admin-success" role="status">{notice}</p>}
        <div className="admin-stats">
          <article><span>CATALOGUE ITEMS</span><strong>{products.length}</strong><small>Latest 100 products</small></article>
          <article><span>DRAFT PRODUCTS</span><strong>{products.filter((item) => item.status === "DRAFT").length}</strong><small>Awaiting publication</small></article>
          <article><span>PUBLISHED</span><strong>{products.filter((item) => item.status === "PUBLISHED").length}</strong><small>Visible catalogue status</small></article>
        </div>
        <nav className="admin-tabs" aria-label="Admin sections">
          <button className={tab === "products" ? "selected" : ""} onClick={() => setTab("products")}>Products</button>
          {user.role === "ADMIN" && <button className={tab === "audit" ? "selected" : ""} onClick={() => setTab("audit")}>Audit log</button>}
        </nav>
        {tab === "products" ? (
          <section className="admin-panel-grid">
            <form className="admin-panel admin-create-form" onSubmit={createProduct}>
              <p className="admin-kicker">CATALOGUE</p><h2>Add a product</h2><p className="admin-muted">New items are saved as drafts and are not shown in the storefront.</p>
              <label>Product name<input required maxLength={160} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
              <label>URL slug <input value={form.slug} placeholder="Generated from product name" onChange={(event) => setForm({ ...form, slug: event.target.value })} /></label>
              <label>Category<input required maxLength={80} value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} /></label>
              <label>Description<textarea required maxLength={10000} rows={4} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
              <div className="admin-price-row"><label>Price<input type="number" required min="0" step="0.01" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label><label>Currency<select value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value as "BDT" | "USD" })}><option value="BDT">BDT (৳)</option><option value="USD">USD ($)</option></select></label></div>
              <button className="admin-primary" disabled={busy}>{busy ? "Saving…" : "Save as draft"} <span>→</span></button>
            </form>
            <section className="admin-panel admin-product-list">
              <div className="admin-list-heading"><div><p className="admin-kicker">INVENTORY</p><h2>Recent products</h2></div><button onClick={() => void loadProducts()} disabled={busy}>Refresh ↻</button></div>
              {products.length === 0 ? <p className="admin-empty">No database products yet. Add your first product using the form.</p> : products.map((product) => (
                <article className="admin-product-row" key={product.id}>
                  <div className="admin-product-details"><strong>{product.name}</strong><small>{product.category} · {product.slug}</small><div className="admin-product-prices">{product.prices.map((price) => <span key={price.currency}>{price.currency} {(Number(price.amountMinor) / 100).toFixed(2)}</span>)}</div></div>
                  <div className="admin-product-actions"><span className={`admin-status status-${product.status.toLowerCase()}`}>{product.status}</span><select aria-label={`Status for ${product.name}`} value={product.status} disabled={busy} onChange={(event) => void changeStatus(product, event.target.value as Product["status"])}><option value="DRAFT">Draft</option><option value="PUBLISHED">Published</option><option value="ARCHIVED">Archived</option></select></div>
                </article>
              ))}
            </section>
          </section>
        ) : (
          <section className="admin-panel">
            <div className="admin-list-heading"><div><p className="admin-kicker">SECURITY & OPERATIONS</p><h2>Recent audit events</h2><p className="admin-muted">Latest 50 records. This view is restricted to administrators.</p></div><button onClick={() => void loadAudit()}>Refresh ↻</button></div>
            {audit.length === 0 ? <p className="admin-empty">No audit events are available yet.</p> : <div className="admin-audit-list">{audit.map((entry) => <article key={entry.id}><div><strong>{entry.action}</strong><small>{entry.actor?.name ?? "System"} · {entry.actor?.email ?? "No actor"} · {entry.entityType}{entry.entityId ? ` #${entry.entityId.slice(0, 8)}` : ""}</small></div><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></article>)}</div>}
          </section>
        )}
        <p className="admin-disclaimer">Supplier costs and internal inventory details are not exposed in the public storefront. Live checkout, payments and shipping are not enabled yet.</p>
      </div>
    </main>
  );
}
