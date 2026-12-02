"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type Status = "PENDING" | "CONFIRMED" | "PROCESSING" | "SHIPPED" | "DELIVERED" | "CANCELLED";
type Order = {
  id: string; customerName: string; customerEmail: string; customerPhone: string;
  currency: "BDT" | "USD"; status: Status; paymentStatus: string;
  subtotalMinor: string; shippingMinor: string; discountMinor: string; totalMinor: string;
  shippingAddress1: string; shippingAddress2?: string | null; shippingCity: string;
  shippingRegion?: string | null; shippingPostalCode?: string | null; shippingCountry: string;
  customerNote?: string | null; createdAt: string; updatedAt: string;
  items: { id: string; productName: string; productSlug: string; variantSku?: string | null;
    quantity: number; unitPriceMinor: string; lineTotalMinor: string; stockReserved?: boolean | null }[];
  auditHistory: { id: string; action: string; metadata: unknown; createdAt: string;
    actor: { name: string; role: string } | null }[];
};
type User = { name: string; role: string };
type Page = { limit: number; hasMore: boolean; nextCursor: string | null };

const statusOptions: Status[] = ["PENDING", "CONFIRMED", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"];
const nextStatus: Record<Status, Status[]> = {
  PENDING: ["CONFIRMED", "CANCELLED"], CONFIRMED: ["PROCESSING", "CANCELLED"],
  PROCESSING: ["SHIPPED", "CANCELLED"], SHIPPED: ["DELIVERED"],
  DELIVERED: [], CANCELLED: [],
};
const money = (minor: string, currency: string) => new Intl.NumberFormat("en", {
  style: "currency", currency, minimumFractionDigits: 2,
}).format(Number(minor) / 100);
async function json(response: Response) {
  return response.json().catch(() => ({})) as Promise<Record<string, unknown>>;
}

export default function AdminOrdersPage() {
  const [user, setUser] = useState<User | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [page, setPage] = useState<Page>({ limit: 25, hasMore: false, nextCursor: null });
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Order | null>(null);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadOrders = useCallback(async (nextCursor: string | null = null) => {
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ limit: "25" });
      if (status) params.set("status", status);
      if (query.trim()) params.set("q", query.trim());
      if (nextCursor) params.set("cursor", nextCursor);
      const response = await fetch(`/api/admin/orders?${params}`, { cache: "no-store" });
      const body = await json(response);
      if (!response.ok) throw new Error(String(body.error ?? "Could not load orders."));
      setOrders((body.data as Order[]) ?? []);
      setPage((body.page as Page) ?? { limit: 25, hasMore: false, nextCursor: null });
      setCursor(nextCursor);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load orders."); }
    finally { setLoading(false); }
  }, [status, query]);

  const loadDetail = useCallback(async (id: string) => {
    setError("");
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = await json(response);
      if (!response.ok) throw new Error(String(body.error ?? "Could not load order."));
      setSelected(body.data as Order);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load order."); }
  }, []);

  useEffect(() => {
    let active = true;
    void fetch("/api/admin/auth/me", { cache: "no-store" }).then(json).then(body => {
      if (active && body.user) setUser(body.user as User);
      if (active && !body.user) setError("Please sign in to access order management.");
    }).catch(() => { if (active) setError("Admin service is unavailable."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => { if (user) void loadOrders(null); }, [user, loadOrders]);

  async function updateStatus(target: Status) {
    if (!selected) return;
    if (target === "CANCELLED" && !window.confirm("Cancel this order and release only its recorded stock reservations?")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(selected.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: target, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
      });
      const body = await json(response);
      if (!response.ok) throw new Error(String(body.error ?? "Could not update order."));
      setNotice(`Order status updated to ${target.toLowerCase()}.`);
      setReason("");
      await loadOrders(cursor);
      await loadDetail(selected.id);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update order."); }
    finally { setBusy(false); }
  }

  const canChange = user?.role === "ADMIN" || user?.role === "OPERATIONS";
  return <main className="admin-shell">
    <header className="admin-topbar">
      <Link className="admin-brand" href="/">SMART <span>ZONE</span><small>ADMIN</small></Link>
      <div className="admin-account"><div><strong>{user?.name ?? "Staff workspace"}</strong><small>ORDER MANAGEMENT</small></div><Link href="/admin">Dashboard</Link></div>
    </header>
    <div className="admin-content">
      <div className="admin-welcome"><div><p className="admin-kicker">FULFILMENT & CUSTOMER CARE</p><h1>Orders</h1><p className="admin-muted">Search orders, review customer details and advance fulfilment through controlled steps.</p></div><Link href="/admin" className="admin-store-link">← Dashboard</Link></div>
      {error && <p className="admin-error" role="alert">{error}</p>}
      {notice && <p className="admin-success" role="status">{notice}</p>}
      <section className="admin-panel">
        <div className="admin-list-heading"><div><p className="admin-kicker">ORDER QUEUE</p><h2>All orders</h2></div><button onClick={() => void loadOrders(null)} disabled={loading}>Refresh ↻</button></div>
        <div className="admin-order-filters">
          <label>Search<input value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void loadOrders(null); }} placeholder="Order ID, customer, email or phone" /></label>
          <label>Status<select value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option>{statusOptions.map(s => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select></label>
          <button onClick={() => void loadOrders(null)} disabled={loading}>Apply filters</button>
        </div>
        {loading ? <p className="admin-empty">Loading orders…</p> : orders.length === 0 ? <p className="admin-empty">No orders match these filters.</p> :
          <div className="admin-audit-list">{orders.map(order => <button type="button" className="admin-order-row" key={order.id} onClick={() => void loadDetail(order.id)}>
            <span><strong>#{order.id}</strong><small>{order.customerName} · {order.customerEmail}</small></span>
            <span><strong>{money(order.totalMinor, order.currency)}</strong><small>{new Date(order.createdAt).toLocaleString()}</small></span>
            <span><em className={`admin-status status-${order.status.toLowerCase()}`}>{order.status}</em><small>Payment: {order.paymentStatus}</small></span>
          </button>)}</div>}
        <div className="admin-order-pagination"><button disabled={!cursor || loading} onClick={() => void loadOrders(null)}>First page</button><button disabled={!page.hasMore || loading} onClick={() => page.nextCursor && void loadOrders(page.nextCursor)}>Next page →</button></div>
      </section>
      {selected && <section className="admin-panel admin-order-detail">
        <div className="admin-list-heading"><div><p className="admin-kicker">ORDER DETAILS</p><h2>#{selected.id}</h2><p className="admin-muted">Created {new Date(selected.createdAt).toLocaleString()}</p></div><button onClick={() => setSelected(null)}>Close</button></div>
        <div className="admin-order-grid">
          <div><h3>Customer</h3><p><strong>{selected.customerName}</strong><br />{selected.customerEmail}<br />{selected.customerPhone}</p></div>
          <div><h3>Shipping address</h3><p>{selected.shippingAddress1}{selected.shippingAddress2 ? `, ${selected.shippingAddress2}` : ""}<br />{selected.shippingCity}{selected.shippingRegion ? `, ${selected.shippingRegion}` : ""} {selected.shippingPostalCode ?? ""}<br />{selected.shippingCountry}</p></div>
          <div><h3>Payment</h3><p><strong>{selected.paymentStatus}</strong><br />{selected.currency} · {money(selected.totalMinor, selected.currency)}</p><small>Payment status is controlled only by verified provider confirmation.</small></div>
        </div>
        <h3>Items</h3>
        <div className="admin-audit-list">{selected.items.map(item => <article key={item.id}><div><strong>{item.productName}</strong><small>{item.productSlug}{item.variantSku ? ` · ${item.variantSku}` : ""} · Qty {item.quantity}{item.stockReserved === null ? " · reservation needs reconciliation" : item.stockReserved ? " · stock reserved" : " · no stock reservation"}</small></div><strong>{money(item.lineTotalMinor, selected.currency)}</strong></article>)}</div>
        <div className="admin-order-total"><span>Subtotal</span><strong>{money(selected.subtotalMinor, selected.currency)}</strong><span>Shipping</span><strong>{money(selected.shippingMinor, selected.currency)}</strong><span>Discount</span><strong>{money(selected.discountMinor, selected.currency)}</strong><span>Total</span><strong>{money(selected.totalMinor, selected.currency)}</strong></div>
        {selected.customerNote && <p><strong>Customer note:</strong> {selected.customerNote}</p>}
        <section className="admin-order-audit">
          <div><p className="admin-kicker">ACCOUNTABILITY</p><h3>Order activity history</h3></div>
          {selected.auditHistory?.length ? <div className="admin-audit-list">{selected.auditHistory.map(event => <article key={event.id}>
            <div><strong>{event.action.replaceAll(".", " ")}</strong><small>{event.actor ? event.actor.name + " · " + event.actor.role : "System / customer"} · {new Date(event.createdAt).toLocaleString()}</small>
            {event.metadata !== null && typeof event.metadata === "object" && <small>{Object.entries(event.metadata as Record<string, unknown>).map(([key, value]) => key + ": " + (typeof value === "string" ? value : JSON.stringify(value))).join(" · ")}</small>}</div>
          </article>)}</div> : <p className="admin-muted">No activity has been recorded for this order yet.</p>}
        </section>
        <div className="admin-order-actions"><div><p className="admin-kicker">FULFILMENT STATUS</p><h3>{selected.status}</h3><p className="admin-muted">Allowed next steps: {nextStatus[selected.status].length ? nextStatus[selected.status].join(", ") : "No further transitions"}.</p></div>
          {canChange && nextStatus[selected.status].length > 0 && <div className="admin-order-controls"><label>Change reason (optional)<input maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="Customer request, dispatch update…" /></label>{nextStatus[selected.status].map(target => <button key={target} disabled={busy} className={target === "CANCELLED" ? "admin-danger" : "admin-primary"} onClick={() => void updateStatus(target)}>{busy ? "Saving…" : target === "CANCELLED" ? "Cancel order" : `Move to ${target.toLowerCase()}`}</button>)}</div>}
        </div>
        {!canChange && <p className="admin-muted">Your role is read-only for order status changes.</p>}
      </section>}
      <p className="admin-disclaimer">Order status changes are audited. Paid or payment-pending orders cannot be cancelled here; reconcile payment/refund with the provider first. Payment is never marked paid manually.</p>
    </div>
  </main>;
}
