import { describe, expect, it } from "vitest";
import { newMerchantReference } from "@/app/lib/payment-providers";

describe("payment provider references", () => {
  it("generates unpredictable unique-format merchant references", () => {
    const first = newMerchantReference();
    const second = newMerchantReference();
    expect(first).toMatch(/^SZ-[a-f0-9]{32}$/);
    expect(second).toMatch(/^SZ-[a-f0-9]{32}$/);
    expect(first).not.toBe(second);
  });
});
