import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as createOrder } from "@/app/api/orders/route";

function checkoutRequest(body: string, origin = "https://shop.example") {
  return new NextRequest("https://shop.example/api/orders", {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "idempotency-key": "validation-test-key-0001",
    },
    body,
  });
}

describe("public checkout request validation", () => {
  it.each(["null", "[]", '"checkout"', "42", "true"])(
    "rejects valid JSON that is not an object (%s)",
    async (body) => {
      const response = await createOrder(checkoutRequest(body));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: "Request body must be a JSON object.",
      });
    },
  );

  it("rejects malformed JSON without throwing", async () => {
    const response = await createOrder(checkoutRequest("{"));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Request body must be valid JSON.",
    });
  });

  it("rejects requests with a mismatched origin before parsing checkout data", async () => {
    const response = await createOrder(checkoutRequest("null", "https://attacker.example"));
    expect(response.status).toBe(403);
  });
});
