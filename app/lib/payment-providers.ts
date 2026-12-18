import "server-only";

import type { CurrencyCode, PaymentProvider } from "@prisma/client";

type CheckoutOrder = {
  id: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  currency: CurrencyCode;
  totalMinor: bigint;
  shippingAddress1: string;
  shippingCity: string;
  shippingPostalCode: string | null;
  shippingCountry: string;
};

export type ProviderSession = {
  providerSessionId: string;
  redirectUrl: string;
  clientSecret?: string;
};

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Payment provider is not configured: ${name}`);
  return value;
}

function majorUnits(minor: bigint): string {
  const whole = minor / 100n;
  const fraction = (minor % 100n).toString().padStart(2, "0");
  return `${whole}.${fraction}`;
}

async function readProviderJson(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Payment provider request failed.");
  }
  return body as Record<string, unknown>;
}

export async function createProviderSession(input: {
  provider: PaymentProvider;
  order: CheckoutOrder;
  merchantReference: string;
  idempotencyKey: string;
}): Promise<ProviderSession> {
  if (input.order.totalMinor <= 0n) throw new Error("Order total must be positive.");

  if (input.provider === "SSLCOMMERZ") {
    if (input.order.currency !== "BDT") throw new Error("SSLCommerz only supports BDT orders.");
    const storeId = requiredEnv("SSLCOMMERZ_STORE_ID");
    const storePassword = requiredEnv("SSLCOMMERZ_STORE_PASSWORD");
    const ipnUrl = requiredEnv("SSLCOMMERZ_IPN_URL");
    const publicUrl = new URL(requiredEnv("SMART_ZONE_PUBLIC_URL"));
    if (process.env.NODE_ENV === "production" && publicUrl.protocol !== "https:") {
      throw new Error("SMART_ZONE_PUBLIC_URL must use HTTPS in production.");
    }
    if (new URL(ipnUrl).protocol !== "https:") {
      throw new Error("SSLCOMMERZ_IPN_URL must use HTTPS.");
    }
    const mode = process.env.SSLCOMMERZ_MODE === "live" ? "live" : "sandbox";
    if (mode === "live") {
      throw new Error("SSLCommerz live payments are disabled until verified IPN processing is deployed.");
    }
    const endpoint = "https://sandbox.sslcommerz.com/gwprocess/v4/api.php";
    const form = new URLSearchParams({
      store_id: storeId,
      store_passwd: storePassword,
      total_amount: majorUnits(input.order.totalMinor),
      currency: "BDT",
      tran_id: input.merchantReference,
      success_url: `${publicUrl.origin}/checkout/result?order=${encodeURIComponent(input.order.id)}`,
      fail_url: `${publicUrl.origin}/checkout/result?order=${encodeURIComponent(input.order.id)}`,
      cancel_url: `${publicUrl.origin}/checkout/result?order=${encodeURIComponent(input.order.id)}`,
      ipn_url: ipnUrl,
      shipping_method: "NO",
      product_name: "Smart Zone order",
      product_category: "General",
      product_profile: "general",
      cus_name: input.order.customerName,
      cus_email: input.order.customerEmail,
      cus_add1: input.order.shippingAddress1,
      cus_city: input.order.shippingCity,
      cus_postcode: input.order.shippingPostalCode || "0000",
      cus_country: input.order.shippingCountry,
      cus_phone: input.order.customerPhone,
    });
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const data = await readProviderJson(response);
    if (data.status !== "SUCCESS" || typeof data.GatewayPageURL !== "string"
      || typeof data.sessionkey !== "string") {
      throw new Error("SSLCommerz did not return a valid hosted checkout session.");
    }
    const gatewayUrl = new URL(data.GatewayPageURL);
    if (gatewayUrl.protocol !== "https:" || !gatewayUrl.hostname.endsWith(".sslcommerz.com")) {
      throw new Error("SSLCommerz returned an untrusted checkout URL.");
    }
    return { providerSessionId: data.sessionkey, redirectUrl: gatewayUrl.toString() };
  }

  if (input.order.currency !== "USD") throw new Error("Stripe only supports USD orders.");
  const secret = requiredEnv("STRIPE_SECRET_KEY");
  if (!secret.startsWith("sk_test_")) {
    throw new Error("Stripe live payments are disabled until verified webhook processing is deployed.");
  }
  if (input.order.totalMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Order amount exceeds the supported payment limit.");
  }
  const form = new URLSearchParams({
    amount: input.order.totalMinor.toString(),
    currency: "usd",
    "automatic_payment_methods[enabled]": "true",
    "receipt_email": input.order.customerEmail,
    "metadata[orderId]": input.order.id,
    "metadata[merchantReference]": input.merchantReference,
    description: `Smart Zone order ${input.order.id}`,
  });
  const response = await fetch("https://api.stripe.com/v1/payment_intents", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": input.idempotencyKey,
    },
    body: form,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const data = await readProviderJson(response);
  if (typeof data.id !== "string" || typeof data.client_secret !== "string") {
    throw new Error("Stripe did not return a valid payment intent.");
  }
  return {
    providerSessionId: data.id,
    redirectUrl: "",
    clientSecret: data.client_secret,
  };
}

