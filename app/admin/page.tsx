"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

type AdminUser = { id: string; email: string; name: string; role: "ADMIN" | "CATALOG_MANAGER" | "CUSTOMER" };
type Product = {
  id: string; name: string; slug: string; category: string; status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  prices: { currency: "BDT" | "USD"; amountMinor: string }[]; updatedAt: string;
};
type Supplier = { id: string; name: string; contactEmail: string | null; website: string | null; isActive: boolean; _count: { offers: number } };
type SupplierOffer = { id: string; supplierSku: string; unitCostMinor: string; currency: "BDT" | "USD"; estimatedLeadTimeDays: number | null; product: { name: string; slug: string }; supplier: { name: string; isActive: boolean } };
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
  const [tab, setTab] = useState<"products" | "suppliers" | "audit">("products");
  const [products, setProducts] = useState<Product[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [offers, setOffers] = useState<SupplierOffer[]>([]);
  const [supplierForm, setSupplierForm] = useState({ name: "", contactEmail: "", website: "" });
  const [editingSupplier, setEditingSupplier] = useState<{ id: string; name: string; contactEmail: string; website: string } | null>(null);
  const [offerForm, setOfferForm] = useState({ productId: "", supplierId: "", supplierSku: "", unitCost: "", currency: "BDT" as "BDT" | "USD", lead: "" });
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({ name: "", slug: "", category: "Electronics", description: "", amount: "", currency: "BDT" as "BDT" | "USD" });

  const loadProducts = useCallback(async () => {
    const response = await fetch("/api/admin/products", { cache: "no-store" });
    const body = await readJson(response);
    if (!response.ok) throw new Error(String(body.error ?? "Could not load products."));
    setProducts((body.data as Product[]) ?? []);
  }, []);

  const loadSuppliers = useCallback(async () => {
    const [sr, or] = await Promise.all([fetch("/api/admin/suppliers", { cache: "no-store" }), fetch("/api/admin/supplier-offers", { cache: "no-store" })]);
    const [sb, ob] = await Promise.all([readJson(sr), readJson(or)]);
    if (!sr.ok) throw new Error(String(sb.error ?? "Could not load suppliers."));
    if (!or.ok) throw new Error(String(ob.error ?? "Could not load sourcing offers."));
    setSuppliers((sb.data as Supplier[]) ?? []); setOffers((ob.data as SupplierOffer[]) ?? []);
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
    void loadSuppliers().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load suppliers."));
    if (user.role === "ADMIN") void loadAudit().catch(() => undefined);
  }, [user, loadProducts, loadAudit, loadSuppliers]);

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
      setUser(null); setProducts([]); setAudit([]); setSuppliers([]); setOffers([]);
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

  async function createSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/suppliers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: supplierForm.name, contactEmail: supplierForm.contactEmail || null, website: supplierForm.website || null }) });
      const body = await readJson(response); if (!response.ok) throw new Error(String(body.error ?? "Could not create supplier."));
      setSupplierForm({ name: "", contactEmail: "", website: "" }); setNotice("Supplier added."); await loadSuppliers();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not create supplier."); } finally { setBusy(false); }
  }

  async function saveSupplier() {
    if (!editingSupplier) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/suppliers/${encodeURIComponent(editingSupplier.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editingSupplier.name, contactEmail: editingSupplier.contactEmail || null, website: editingSupplier.website || null }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error(String(body.error ?? "Could not update supplier."));
      setEditingSupplier(null); setNotice("Supplier details updated."); await loadSuppliers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update supplier.");
    } finally { setBusy(false); }
  }

  async function toggleSupplier(supplier: Supplier) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/suppliers/${encodeURIComponent(supplier.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !supplier.isActive }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error(String(body.error ?? "Could not change supplier status."));
      setNotice(supplier.isActive ? "Supplier deactivated. Existing sourcing history is preserved." : "Supplier activated.");
      await loadSuppliers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not change supplier status.");
    } finally { setBusy(false); }
  }

  async function createOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    const unitCostMinor = Math.round(Number(offerForm.unitCost) * 100);
    if (!Number.isSafeInteger(unitCostMinor) || unitCostMinor < 0) { setError("Enter a valid non-negative sourcing cost."); setBusy(false); return; }
    try {
      const response = await fetch("/api/admin/supplier-offers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ productId: offerForm.productId, supplierId: offerForm.supplierId, supplierSku: offerForm.supplierSku, unitCostMinor: String(unitCostMinor), currency: offerForm.currency, estimatedLeadTimeDays: offerForm.lead === "" ? null : Number(offerForm.lead) }) });
      const body = await readJson(response); if (!response.ok) throw new Error(String(body.error ?? "Could not save sourcing offer."));
      setOfferForm({ productId: "", supplierId: "", supplierSku: "", unitCost: "", currency: "BDT", lead: "" }); setNotice("Sourcing offer saved."); await loadSuppliers();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save sourcing offer."); } finally { setBusy(false); }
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
        <div className="admin-welcome"><div><p className="admin-kicker">CONTROL CENTER</p><h1>Good to see you, {user.name.split(" ")[0]}.</h1><p className="admin-muted">Manage your catalogue and keep operations moving.</p></div><div className="admin-account"><Link href="/admin/orders" className="admin-store-link">Manage orders →</Link><Link href="/" className="admin-store-link">View storefront ↗</Link></div></div>
        {error && <p className="admin-error" role="alert">{error}</p>}
        {notice && <p className="admin-success" role="status">{notice}</p>}
        <div className="admin-stats">
          <article><span>CATALOGUE ITEMS</span><strong>{products.length}</strong><small>Latest 100 products</small></article>
          <article><span>DRAFT PRODUCTS</span><strong>{products.filter((item) => item.status === "DRAFT").length}</strong><small>Awaiting publication</small></article>
          <article><span>PUBLISHED</span><strong>{products.filter((item) => item.status === "PUBLISHED").length}</strong><small>Visible catalogue status</small></article>
        </div>
        <nav className="admin-tabs" aria-label="Admin sections">
          <button className={tab === "products" ? "selected" : ""} onClick={() => setTab("products")}>Products</button>
          <button className={tab === "suppliers" ? "selected" : ""} onClick={() => setTab("suppliers")}>Suppliers & sourcing</button>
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
        ) : tab === "suppliers" ? (
          <section className="admin-sourcing">
            <div className="admin-panel-grid">
              <form className="admin-panel admin-create-form" onSubmit={createSupplier}>
                <p className="admin-kicker">SUPPLIER DIRECTORY</p><h2>Add supplier</h2><p className="admin-muted">Store supplier contact details for internal sourcing.</p>
                <label>Supplier name<input required maxLength={160} value={supplierForm.name} onChange={(event) => setSupplierForm({ ...supplierForm, name: event.target.value })} /></label>
                <label>Contact email<input type="email" value={supplierForm.contactEmail} onChange={(event) => setSupplierForm({ ...supplierForm, contactEmail: event.target.value })} /></label>
                <label>Website<input type="url" placeholder="https://" value={supplierForm.website} onChange={(event) => setSupplierForm({ ...supplierForm, website: event.target.value })} /></label>
                <button className="admin-primary" disabled={busy}>{busy ? "Saving…" : "Add supplier"} <span>→</span></button>
              </form>
              <form className="admin-panel admin-create-form" onSubmit={createOffer}>
                <p className="admin-kicker">PRIVATE SOURCING</p><h2>Add supplier offer</h2><p className="admin-muted">Supplier costs are visible only to authorized catalogue staff.</p>
                <label>Product<select required value={offerForm.productId} onChange={(event) => setOfferForm({ ...offerForm, productId: event.target.value })}><option value="">Choose product</option>{products.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                <label>Supplier<select required value={offerForm.supplierId} onChange={(event) => setOfferForm({ ...offerForm, supplierId: event.target.value })}><option value="">Choose active supplier</option>{suppliers.filter((item) => item.isActive).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                <label>Supplier SKU<input required maxLength={120} value={offerForm.supplierSku} onChange={(event) => setOfferForm({ ...offerForm, supplierSku: event.target.value })} /></label>
                <div className="admin-price-row"><label>Unit cost<input type="number" required min="0" step="0.01" value={offerForm.unitCost} onChange={(event) => setOfferForm({ ...offerForm, unitCost: event.target.value })} /></label><label>Currency<select value={offerForm.currency} onChange={(event) => setOfferForm({ ...offerForm, currency: event.target.value as "BDT" | "USD" })}><option value="BDT">BDT</option><option value="USD">USD</option></select></label></div>
                <label>Estimated lead time (days)<input type="number" min="0" max="3650" step="1" value={offerForm.lead} onChange={(event) => setOfferForm({ ...offerForm, lead: event.target.value })} /></label>
                <button className="admin-primary" disabled={busy || products.length === 0 || suppliers.every((item) => !item.isActive)}>{busy ? "Saving…" : "Save sourcing offer"} <span>→</span></button>
              </form>
            </div>
            <section className="admin-panel">
              <div className="admin-list-heading"><div><p className="admin-kicker">SUPPLIER DIRECTORY</p><h2>Suppliers ({suppliers.length})</h2></div><button onClick={() => void loadSuppliers()} disabled={busy}>Refresh ↻</button></div>
              {suppliers.length === 0 ? <p className="admin-empty">No suppliers added yet.</p> : suppliers.map((supplier) => <article className="admin-product-row" key={supplier.id}><div className="admin-product-details">{editingSupplier?.id === supplier.id ? <div className="admin-supplier-edit"><label>Name<input value={editingSupplier.name} maxLength={160} onChange={(event) => setEditingSupplier({ ...editingSupplier, name: event.target.value })} /></label><label>Email<input type="email" value={editingSupplier.contactEmail} onChange={(event) => setEditingSupplier({ ...editingSupplier, contactEmail: event.target.value })} /></label><label>Website<input type="url" value={editingSupplier.website} onChange={(event) => setEditingSupplier({ ...editingSupplier, website: event.target.value })} /></label><button onClick={() => void saveSupplier()} disabled={busy || !editingSupplier.name.trim()}>Save</button><button onClick={() => setEditingSupplier(null)} disabled={busy}>Cancel</button></div> : <><strong>{supplier.name}</strong><small>{supplier.contactEmail ?? "No contact email"}{supplier.website ? ` · ${supplier.website}` : ""}</small></>}</div><div className="admin-product-actions"><span className={`admin-status ${supplier.isActive ? "status-published" : "status-archived"}`}>{supplier.isActive ? "ACTIVE" : "INACTIVE"}</span><small>{supplier._count.offers} offers</small>{editingSupplier?.id !== supplier.id && <><button disabled={busy} onClick={() => setEditingSupplier({ id: supplier.id, name: supplier.name, contactEmail: supplier.contactEmail ?? "", website: supplier.website ?? "" })}>Edit</button><button disabled={busy} onClick={() => void toggleSupplier(supplier)}>{supplier.isActive ? "Deactivate" : "Activate"}</button></>}</div></article>)}
            </section>
            <section className="admin-panel">
              <div className="admin-list-heading"><div><p className="admin-kicker">PRIVATE COST DATA</p><h2>Sourcing offers ({offers.length})</h2></div></div>
              {offers.length === 0 ? <p className="admin-empty">No sourcing offers recorded yet.</p> : offers.map((offer) => <article className="admin-product-row" key={offer.id}><div className="admin-product-details"><strong>{offer.product.name}</strong><small>{offer.supplier.name} · SKU {offer.supplierSku}{offer.estimatedLeadTimeDays === null ? "" : ` · ${offer.estimatedLeadTimeDays} day lead time`}</small></div><div className="admin-product-actions"><strong className="admin-private-cost">{offer.currency} {(Number(offer.unitCostMinor) / 100).toFixed(2)}</strong></div></article>)}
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
