import type { HubBody, HubHttpRequest, HubHttpResponse } from "@t3tools/fork-hub-transport/client";

export interface HubRequester {
  readonly request: (request: HubHttpRequest) => Promise<HubHttpResponse>;
  readonly routeForUrl: (url: string) => string | null;
}

async function readAll(body: ReadableStream<Uint8Array>): Promise<ArrayBuffer> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  const read = async (): Promise<void> => {
    const next = await reader.read();
    if (next.done) return;
    chunks.push(next.value);
    return read();
  };
  await read();
  const all = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  chunks.reduce((offset, chunk) => {
    all.set(chunk, offset);
    return offset + chunk.length;
  }, 0);
  return all.buffer;
}

/** A response with a stream. The `Response` of React Native cannot hold one. */
export class HubResponse {
  readonly type = "basic";
  readonly redirected = false;
  readonly statusText = "";
  bodyUsed = false;
  /** Private, so that a logger that prints this object does not show the route. */
  readonly #url: string;
  readonly status: number;
  readonly headers: Headers;
  readonly body: ReadableStream<Uint8Array> | null;

  constructor(url: string, { status, headers, body }: HubHttpResponse) {
    this.#url = url;
    this.status = status;
    this.headers = headers;
    this.body = body;
  }

  get url() {
    return this.#url;
  }

  get ok() {
    return this.status >= 200 && this.status < 300;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    if (this.bodyUsed) throw new TypeError("The response body was already read.");
    this.bodyUsed = true;
    return this.body ? readAll(this.body) : new ArrayBuffer(0);
  }

  async text() {
    return new TextDecoder().decode(await this.arrayBuffer());
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }

  clone() {
    if (this.bodyUsed) throw new TypeError("The response body was already read.");
    const [left, right] = this.body?.tee() ?? [null, null];
    Object.assign(this, { body: left });
    return new HubResponse(this.url, { status: this.status, headers: this.headers, body: right });
  }
}

// The `Blob` of React Native has no `arrayBuffer`.
const blobBytes = (blob: Blob) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(new Error("The file for the upload could not be read."));
    reader.readAsArrayBuffer(blob);
  });

async function* streamChunks(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function encodeBody(body: unknown, headers: Headers): Promise<HubBody | null> {
  const withType = (type: string, bytes: HubBody) => {
    if (type && !headers.has("content-type")) headers.set("content-type", type);
    return bytes;
  };
  if (body === undefined || body === null) return null;
  if (typeof body === "string")
    return withType("text/plain;charset=UTF-8", new TextEncoder().encode(body));
  if (ArrayBuffer.isView(body))
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof URLSearchParams)
    return withType(
      "application/x-www-form-urlencoded;charset=UTF-8",
      new TextEncoder().encode(body.toString()),
    );
  if (body instanceof Blob) return withType(body.type, await blobBytes(body));
  if (body instanceof ReadableStream) return streamChunks(body);
  throw new TypeError(`Unsupported request body for the hub: ${body.constructor?.name}`);
}

/** Sends a request for a PC through the hub, and each other request to the native `fetch`. */
export const createHubFetch =
  (hub: HubRequester, nativeFetch: typeof globalThis.fetch): typeof globalThis.fetch =>
  async (input, init) => {
    const request = typeof input === "string" || input instanceof URL ? null : input;
    const url = request?.url ?? String(input);
    if (!hub.routeForUrl(url)) return nativeFetch(input, init);
    const signal = init?.signal ?? request?.signal ?? undefined;
    signal?.throwIfAborted();
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? request?.headers);
    const hasBody = method !== "GET" && method !== "HEAD";
    const body = await encodeBody(
      init?.body ?? (request && hasBody ? await request.arrayBuffer() : null),
      headers,
    );
    return new HubResponse(
      url,
      await hub.request({ url, method, headers, body, signal }),
    ) as unknown as Response;
  };
