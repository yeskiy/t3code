import type { HubBody, HubHttpRequest, HubHttpResponse } from "@t3tools/fork-hub-transport/client";
import { hubRouteFromUrl } from "@t3tools/fork-hub-transport/protocol";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { createHubFetch } from "./hubFetch";

const ORIGIN = `https://${"0123456789abcdef".repeat(2)}.t3-hub.invalid`;
const text = (value: string) => new TextEncoder().encode(value);

const streamOf = (chunks: ReadonlyArray<Uint8Array>) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk));
      controller.close();
    },
  });

async function bytesOf(body: HubBody | null | undefined): Promise<Uint8Array> {
  if (body instanceof Uint8Array || !body) return body ?? new Uint8Array();
  const chunks = await Array.fromAsync(body);
  return new Uint8Array(chunks.flatMap((chunk) => [...chunk]));
}

function setup(
  answer: Partial<HubHttpResponse> = {},
  request?: (request: HubHttpRequest) => Promise<HubHttpResponse>,
) {
  const requests: HubHttpRequest[] = [];
  const nativeFetch = vi.fn(async () => new Response("native"));
  const hubFetch = createHubFetch(
    {
      routeForUrl: hubRouteFromUrl,
      request: async (sent) => {
        requests.push(sent);
        return request
          ? request(sent)
          : { status: 200, headers: new Headers(), body: streamOf([]), ...answer };
      },
    },
    nativeFetch,
  );
  return { hubFetch, nativeFetch, requests };
}

// The `Blob` of React Native has no `arrayBuffer`, and Node has no `FileReader`.
beforeAll(() => {
  vi.stubGlobal(
    "FileReader",
    class {
      result: ArrayBuffer | null = null;
      onload = () => {};
      readAsArrayBuffer(blob: Blob) {
        void new Response(blob).arrayBuffer().then((result) => {
          this.result = result;
          this.onload();
        });
      }
    },
  );
  return () => vi.unstubAllGlobals();
});

describe("requests", () => {
  it("leaves each other address to the native fetch", async () => {
    const { hubFetch, nativeFetch, requests } = setup();
    const init = { headers: { authorization: "Bearer x" } };
    expect(await (await hubFetch("https://example.org/x", init)).text()).toBe("native");
    expect(nativeFetch).toHaveBeenCalledWith("https://example.org/x", init);
    expect(requests).toEqual([]);
  });

  it.each<[string, () => BodyInit, string, string | null]>([
    ["a string", () => "h\u00e9", "h\u00e9", "text/plain;charset=UTF-8"],
    ["an ArrayBuffer", () => text("data").buffer as ArrayBuffer, "data", null],
    ["a view with an offset", () => text("--data--").subarray(2, 6), "data", null],
    ["a Blob", () => new Blob(["da", "ta"], { type: "image/png" }), "data", "image/png"],
    [
      "URLSearchParams",
      () => new URLSearchParams({ a: "1 2" }),
      "a=1+2",
      "application/x-www-form-urlencoded;charset=UTF-8",
    ],
    ["a stream", () => streamOf([text("da"), text("ta")]), "data", null],
  ])("sends %s", async (_name, body, expected, type) => {
    const { hubFetch, nativeFetch, requests } = setup();
    await hubFetch(`${ORIGIN}/api?x=1`, { method: "post", body: body() });
    expect(requests[0]).toMatchObject({ method: "POST", url: `${ORIGIN}/api?x=1` });
    expect(new TextDecoder().decode(await bytesOf(requests[0]!.body))).toBe(expected);
    expect(requests[0]!.headers.get("content-type")).toBe(type);
    expect(nativeFetch).not.toHaveBeenCalled();
  });

  it("refuses a body that it cannot encode, and sends nothing", async () => {
    const { hubFetch, requests } = setup();
    await expect(
      hubFetch(`${ORIGIN}/api`, { method: "POST", body: new FormData() }),
    ).rejects.toThrow("Unsupported request body for the hub: FormData");
    expect(requests).toEqual([]);
  });

  it("keeps the method, the headers, and the body of a Request", async () => {
    const { hubFetch, requests } = setup();
    await hubFetch(
      new Request(`${ORIGIN}/api`, { method: "PUT", headers: { dpop: "proof" }, body: "data" }),
    );
    expect(requests[0]!.method).toBe("PUT");
    expect(requests[0]!.headers.get("dpop")).toBe("proof");
    expect(new TextDecoder().decode(await bytesOf(requests[0]!.body))).toBe("data");
  });

  it("rejects with the reason of a signal that is already aborted", async () => {
    const { hubFetch, requests } = setup();
    const signal = AbortSignal.abort(new Error("the user left"));
    await expect(hubFetch(`${ORIGIN}/api`, { signal })).rejects.toThrow("the user left");
    expect(requests).toEqual([]);
  });

  it("gives the signal to the transport", async () => {
    const { signal } = new AbortController();
    const { hubFetch, requests } = setup();
    await hubFetch(`${ORIGIN}/api`, { signal });
    expect(requests[0]!.signal).toBe(signal);
  });
});

describe("responses", () => {
  const answer = () => ({ body: streamOf([text('{"a"'), text(":1}")]) });

  it("gives the complete data of two chunks in each form", async () => {
    const get = async () => setup(answer()).hubFetch(`${ORIGIN}/api`);
    expect(await (await get()).text()).toBe('{"a":1}');
    expect(await (await get()).json()).toEqual({ a: 1 });
    expect(new Uint8Array(await (await get()).arrayBuffer())).toEqual(text('{"a":1}'));
    const response = await get();
    expect(await response.clone().text()).toBe('{"a":1}');
    expect(await new Response(response.body).text()).toBe('{"a":1}');
  });

  it("refuses to read a body twice", async () => {
    const response = await setup(answer()).hubFetch(`${ORIGIN}/api`);
    await response.text();
    await expect(response.text()).rejects.toThrow("already read");
  });

  it("keeps the route out of the printed fields", async () => {
    const response = await setup().hubFetch(`${ORIGIN}/api`);
    expect(response.url).toBe(`${ORIGIN}/api`);
    expect(JSON.stringify(Object.entries(response))).not.toContain("t3-hub.invalid");
  });

  it("has no body for status 204", async () => {
    const response = await setup({ status: 204, body: null }).hubFetch(`${ORIGIN}/api`);
    expect(response).toMatchObject({ ok: true, status: 204, body: null });
    expect(await response.text()).toBe("");
  });
});
