import { describe, expect, it } from "vitest";
import { readBoundedBody } from "@/app/lib/request-body";

function streamedRequest(chunks: string[], headers = new Headers()) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return {
    headers,
    body,
  } as unknown as Request;
}

describe("bounded request body reader", () => {
  it("reads a body within the byte limit", async () => {
    const request = streamedRequest(["hello", " ", "world"]);
    await expect(readBoundedBody(request, 11)).resolves.toBe("hello world");
  });

  it("rejects a body that exceeds the limit across chunks", async () => {
    const request = streamedRequest(["1234", "5678"]);
    await expect(readBoundedBody(request, 7)).resolves.toBeNull();
  });

  it("rejects an oversized declared content length before reading", async () => {
    const request = streamedRequest(["small"], new Headers({ "content-length": "1000" }));
    await expect(readBoundedBody(request, 10)).resolves.toBeNull();
  });

  it("handles an empty request body", async () => {
    const request = { headers: new Headers(), body: null } as unknown as Request;
    await expect(readBoundedBody(request, 10)).resolves.toBe("");
  });

  it("rejects invalid limits", async () => {
    const request = streamedRequest(["x"]);
    await expect(readBoundedBody(request, 0)).rejects.toThrow(RangeError);
  });
});
