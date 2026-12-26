// Adapted from njzydark/t3code (MIT). See NOTICE.md.
import { HubChannel, HubChannelClosedError, type HubStream } from "./channel.ts";
import {
  FrameKind,
  HUB_VERSION,
  HubConnectError,
  hubRequestPath,
  hubRouteFromUrl,
  hubSocketUrl,
  isRecord,
  MAX_SOCKET_MESSAGE,
  readJson,
  readUint32,
  uint32Bytes,
  validateHubAddress,
  virtualHubOrigin,
  type HubAddress,
} from "./protocol.ts";
import type { HubCrypto, HubSocketFactory } from "./secure.ts";

export { HubConnectError, type HubAddress, type HubFailure } from "./protocol.ts";
export type { HubCrypto, HubSocket, HubSocketFactory } from "./secure.ts";

const CONNECT_TIMEOUT = 15_000;
const SIGN_IN_CODE = 4401;
const NO_BODY_STATUS: ReadonlyArray<number> = [204, 205, 304];

export interface HubClientOptions {
  /** The hub session, read for each connection. `null` means that the user must sign in. */
  readonly session: () => Promise<string | null>;
  /** The hub refused this session. Gives a newer one, or `null` when the user must sign in. */
  readonly sessionRefused?: (session: string) => Promise<string | null>;
  /** The private key of this phone, from `generateIdentity`. */
  readonly identity: () => Promise<string>;
  readonly socketFactory?: HubSocketFactory;
  /** Replaces the JavaScript ciphers, for example with native ones. */
  readonly crypto?: HubCrypto;
}

export type HubBody = Uint8Array | AsyncIterable<Uint8Array>;

export interface HubHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body?: HubBody | null | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface HubHttpResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: ReadableStream<Uint8Array> | null;
}

export function decodeHeaders(value: unknown): Headers {
  const entries: ReadonlyArray<unknown> | null = Array.isArray(value) ? value : null;
  if (!entries || entries.length > 128) throw new Error("Invalid hub headers.");
  const headers = new Headers();
  entries.forEach((entry) => {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string"
    )
      throw new Error("Invalid hub headers.");
    try {
      headers.append(entry[0], entry[1]);
    } catch {
      // The platform error can hold the header value.
      throw new Error("Invalid hub headers.");
    }
  });
  return headers;
}

async function abortable<T>(pending: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return pending;
  void pending.catch(() => {});
  signal.throwIfAborted();
  const settled = new AbortController();
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { signal: settled.signal });
      }),
    ]);
  } finally {
    settled.abort();
  }
}

async function* readerChunks(body: ReadableStream<Uint8Array>) {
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

async function sendBody(stream: HubStream, body: HubBody | null | undefined) {
  try {
    if (body instanceof Uint8Array) await stream.write(body);
    else if (body) for await (const chunk of body) await stream.write(chunk);
    await stream.end();
  } catch (error) {
    stream.cancel(error instanceof Error ? error : undefined);
  }
}

async function readHead(stream: HubStream): Promise<Record<string, unknown>> {
  const first = await stream.next();
  const head = !first.done && first.value.kind === FrameKind.Head && readJson(first.value.payload);
  if (!isRecord(head)) throw new Error("The PC sent an invalid response.");
  return head;
}

interface SavedChannel {
  readonly opening: Promise<HubChannel>;
  readonly controller: AbortController;
  /** Set after the handshake. */
  channel?: HubChannel;
  /** Set while the channel has to prove that it works. */
  checking?: Promise<void> | undefined;
}

export class EncryptedHubClient {
  private readonly options: HubClientOptions;
  private readonly addresses = new Map<string, HubAddress>();
  private readonly aliases = new Map<string, string>();
  private readonly channels = new Map<string, SavedChannel>();

  constructor(options: HubClientOptions) {
    this.options = options;
  }

  /** Saves the address of a PC and gives the URLs that reach it through this client. */
  register(address: HubAddress, endpoint?: string) {
    const valid = validateHubAddress(address);
    const previous = this.addresses.get(valid.route);
    if (previous && (previous.peerId !== valid.peerId || previous.hubUrl !== valid.hubUrl))
      this.disconnect(valid.route);
    this.addresses.set(valid.route, valid);
    const httpBaseUrl = endpoint ?? virtualHubOrigin(valid.route);
    if (endpoint) this.aliases.set(new URL(endpoint).host, valid.route);
    return { httpBaseUrl, wsBaseUrl: httpBaseUrl.replace(/^http/, "ws") };
  }

  routeForUrl(value: string): string | null {
    if (!URL.canParse(value)) return null;
    return hubRouteFromUrl(value) ?? this.aliases.get(new URL(value).host) ?? null;
  }

  /** The URL that a DPoP proof must name. Other URLs come back unchanged. */
  proofUrl(value: string): string {
    const route = this.routeForUrl(value);
    return route && this.addresses.has(route)
      ? `${virtualHubOrigin(route)}${hubRequestPath(value)}`
      : value;
  }

  /** Connects to the PC. Rejects with `HubConnectError`, or with the reason of the signal. */
  async open(route: string, signal?: AbortSignal): Promise<void> {
    await abortable(this.channel(route), signal);
  }

  /**
   * Closes each channel that does not answer soon, and new requests wait for that result.
   * `restartOpening` also stops a handshake that began before a long pause of the app.
   */
  checkChannels({ restartOpening = false } = {}) {
    this.channels.forEach((entry, route) => {
      if (entry.checking) return;
      if (!entry.channel) {
        if (restartOpening) this.disconnect(route);
        return;
      }
      entry.checking = entry.channel.check().then((alive) => {
        entry.checking = undefined;
        if (!alive && this.channels.get(route) === entry) this.channels.delete(route);
      });
    });
  }

  disconnect(route: string) {
    const current = this.channels.get(route);
    this.channels.delete(route);
    current?.controller.abort();
    void current?.opening.then(
      (channel) => channel.close(),
      () => {},
    );
  }

  forget(route: string) {
    this.disconnect(route);
    this.addresses.delete(route);
    [...this.aliases]
      .filter(([, saved]) => saved === route)
      .forEach(([host]) => this.aliases.delete(host));
  }

  dispose() {
    [...this.addresses.keys()].forEach((route) => this.forget(route));
  }

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { status, headers, body } = await this.request({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: request.body && readerChunks(request.body),
      signal: request.signal,
    });
    return new Response(body, { status, headers });
  };

  /** An HTTP request with a body as bytes or as an async iterable. */
  async request(request: HubHttpRequest): Promise<HubHttpResponse> {
    const { signal } = request;
    const stream = await this.openStream(
      request.url,
      { type: "http", method: request.method, headers: [...request.headers] },
      signal,
    );
    const settled = new AbortController();
    const abort = () => stream.cancel(signal?.reason);
    signal?.addEventListener("abort", abort, { signal: settled.signal });
    if (signal?.aborted) abort();
    void sendBody(stream, request.body);
    try {
      const { status, headers: list } = await readHead(stream);
      if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599)
        throw new Error("The PC sent an invalid response.");
      const headers = decodeHeaders(list);
      if (request.method !== "HEAD" && !NO_BODY_STATUS.includes(status))
        return { status, headers, body: responseBody(stream, () => settled.abort()) };
      if (!(await stream.next()).done) throw new Error("The PC sent an invalid response.");
      settled.abort();
      return { status, headers, body: null };
    } catch (error) {
      settled.abort();
      stream.cancel();
      throw error;
    }
  }

  socket(url: string, protocols?: string | string[]): HubWebSocket {
    return new HubWebSocket(
      this.openStream(url, {
        type: "websocket",
        protocols: typeof protocols === "string" ? [protocols] : (protocols ?? []),
      }),
      url,
    );
  }

  private async openStream(url: string, metadata: object, signal?: AbortSignal) {
    const route = this.routeForUrl(url);
    if (!route) throw new Error("The address does not belong to a paired PC.");
    const head = { ...metadata, path: hubRequestPath(url) };
    const opening = this.channel(route);
    const channel = await abortable(opening, signal);
    try {
      return await channel.open(head);
    } catch (error) {
      if (!(error instanceof HubChannelClosedError)) throw error;
    }
    // The other side closed the saved connection, and the close event is still on its way.
    if (this.channels.get(route)?.opening === opening) this.channels.delete(route);
    return (await abortable(this.channel(route), signal)).open(head);
  }

  private channel(route: string): Promise<HubChannel> {
    const current = this.channels.get(route);
    if (current?.checking) return current.checking.then(() => this.channel(route));
    if (current) return current.opening;
    const address = this.addresses.get(route);
    if (!address) return Promise.reject(new Error("This PC is not paired."));
    const controller = new AbortController();
    const opening = this.connect(address, controller.signal);
    const entry: SavedChannel = { opening, controller };
    this.channels.set(route, entry);
    const remove = () => {
      if (this.channels.get(route) === entry) this.channels.delete(route);
    };
    void opening
      .then((channel) => {
        entry.channel = channel;
        return channel.done;
      })
      .then(remove, remove);
    return opening;
  }

  private async connect(address: HubAddress, cancelled: AbortSignal): Promise<HubChannel> {
    const session = await this.options.session();
    if (!session) throw new HubConnectError("sign-in", null);
    return this.connectWith(session, address, cancelled);
  }

  private async connectWith(
    session: string,
    address: HubAddress,
    cancelled: AbortSignal,
  ): Promise<HubChannel> {
    try {
      return await this.openChannel(session, address, cancelled);
    } catch (error) {
      if (!(error instanceof HubConnectError) || error.closeCode !== SIGN_IN_CODE) throw error;
      const newer = await this.options.sessionRefused?.(session);
      if (!newer || newer === session || cancelled.aborted) throw error;
      return this.connectWith(newer, address, cancelled);
    }
  }

  private async openChannel(session: string, address: HubAddress, cancelled: AbortSignal) {
    const [privateKey, { openSocket, secureSocket }] = await Promise.all([
      this.options.identity(),
      import("./secure.ts"),
    ]);
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(CONNECT_TIMEOUT)]);
    const socket = await openSocket(
      hubSocketUrl(address.hubUrl),
      { type: "client", v: HUB_VERSION, route: address.route, session },
      this.options.socketFactory ?? ((url) => new WebSocket(url)),
      signal,
    );
    const { wire } = await secureSocket({
      socket,
      privateKey,
      remotePeer: address.peerId,
      initiator: true,
      route: address.route,
      signal,
      ...(this.options.crypto ? { crypto: this.options.crypto } : {}),
    });
    const channel = new HubChannel(wire);
    if (!cancelled.aborted) return channel;
    channel.close();
    throw new HubConnectError("unreachable", null);
  }
}

function responseBody(stream: HubStream, onSettled: () => void) {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const next = await stream.next();
          if (next.done) {
            onSettled();
            controller.close();
          } else if (next.value.kind === FrameKind.Data) {
            controller.enqueue(next.value.payload);
          } else throw new Error("The PC sent an invalid response.");
        } catch (error) {
          onSettled();
          stream.cancel();
          controller.error(error);
        }
      },
      cancel() {
        onSettled();
        stream.cancel();
      },
    },
    { highWaterMark: 0 },
  );
}

// The RPC client needs the browser WebSocket events, also where the platform has no such class.
export class HubWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  bufferedAmount = 0;
  binaryType: "blob" | "arraybuffer" = "blob";
  protocol = "";
  readonly extensions = "";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  // Private, because an error event holds this object, and T3 writes each field of it to the log.
  readonly #url: string;
  #stream: HubStream | undefined;
  private writing = Promise.resolve();
  private closeCode = 1006;
  private closeReason = "";
  private consumer: ((bytes: Uint8Array, binary: boolean) => Promise<void>) | undefined;
  private paused: Promise<void> | undefined;
  private resumeReading: (() => void) | undefined;

  constructor(opening: Promise<HubStream>, url: string) {
    super();
    this.#url = url;
    void this.run(opening).catch(() => {
      this.#stream?.cancel();
      if (this.readyState === 3) return;
      const event = new Event("error");
      this.dispatchEvent(event);
      this.onerror?.(event);
      this.finish();
    });
  }

  get url() {
    return this.#url;
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
    if (this.readyState !== 1) throw new Error("The hub WebSocket is not open.");
    const input =
      typeof data === "string"
        ? new TextEncoder().encode(data)
        : data instanceof Blob
          ? data
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
            : new Uint8Array(data).slice();
    const size = input instanceof Blob ? input.size : input.byteLength;
    if (this.bufferedAmount + size > MAX_SOCKET_MESSAGE) {
      this.close(1009);
      throw new Error("The hub WebSocket has too much unsent data.");
    }
    this.bufferedAmount += size;
    this.writing = this.writing.then(async () => {
      if (!this.#stream) throw new Error("The hub WebSocket is closed.");
      await writeSocketMessage(
        this.#stream,
        input instanceof Blob ? new Uint8Array(await input.arrayBuffer()) : input,
        typeof data !== "string",
      );
      this.bufferedAmount -= size;
    });
    void this.writing.catch(() => this.close());
  }

  /** Takes the messages instead of the events. The next message waits for the promise. */
  consumeMessages(consumer: (bytes: Uint8Array, binary: boolean) => Promise<void>) {
    this.consumer = consumer;
  }

  flushed() {
    return this.writing;
  }

  pause() {
    this.paused ??= new Promise((resolve) => {
      this.resumeReading = resolve;
    });
  }

  resume() {
    this.resumeReading?.();
    this.resumeReading = undefined;
    this.paused = undefined;
  }

  close(code = 1000, reason = "") {
    if (this.readyState >= 2) return;
    if (new TextEncoder().encode(reason).length > 123)
      throw new Error("The WebSocket close reason is too long.");
    this.readyState = 2;
    this.resume();
    this.closeCode = code;
    this.closeReason = reason;
    void this.writing
      .then(async () => {
        await this.#stream?.head({ closeCode: code, closeReason: reason });
        await this.#stream?.end();
      })
      .catch(() => this.#stream?.cancel())
      .then(() => this.finish());
  }

  private finish() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.resume();
    this.bufferedAmount = 0;
    // React Native has Event, but not CloseEvent, as a global.
    const event = Object.assign(new Event("close"), {
      code: this.closeCode,
      reason: this.closeReason,
      wasClean: this.closeCode !== 1006,
    }) as CloseEvent;
    this.dispatchEvent(event);
    this.onclose?.(event);
  }

  private async run(opening: Promise<HubStream>) {
    const stream = await opening;
    this.#stream = stream;
    if (this.readyState !== 0) return stream.cancel();
    const head = await readHead(stream);
    if (head.open === false)
      this.dispatchEvent(
        Object.assign(new Event("rejection"), {
          status: head.status,
          headers: [...decodeHeaders(head.headers)],
        }),
      );
    if (head.open !== true || typeof head.protocol !== "string")
      throw new Error("The PC refused the WebSocket.");
    this.protocol = head.protocol;
    if (this.readyState === 0) this.readyState = 1;
    const event = new Event("open");
    this.dispatchEvent(event);
    this.onopen?.(event);
    await this.readMessages(stream);
    await stream.end();
    this.finish();
  }

  private async readMessages(stream: HubStream) {
    let message = new Uint8Array();
    let offset = 0;
    await readSocketFragments(
      stream,
      async ({ bytes, binary, size, last }) => {
        if (offset === 0) message = new Uint8Array(size);
        message.set(bytes, offset);
        offset = last ? 0 : offset + bytes.length;
        if (last) await this.deliver(message, binary);
      },
      ({ closeCode, closeReason }) => {
        if (typeof closeCode !== "number" || typeof closeReason !== "string") return;
        this.closeCode = closeCode;
        this.closeReason = closeReason;
      },
    );
  }

  private async deliver(bytes: Uint8Array<ArrayBuffer>, binary: boolean) {
    await this.paused;
    if (this.consumer) return this.consumer(bytes, binary);
    const data = !binary
      ? new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      : this.binaryType === "arraybuffer"
        ? bytes.buffer
        : new Blob([bytes]);
    const event = Object.assign(new Event("message"), { data }) as MessageEvent;
    this.dispatchEvent(event);
    this.onmessage?.(event);
    await this.paused;
  }
}

export async function writeSocketMessage(stream: HubStream, bytes: Uint8Array, binary: boolean) {
  if (bytes.length > MAX_SOCKET_MESSAGE) throw new Error("The WebSocket message is too large.");
  await stream.send(binary ? FrameKind.Binary : FrameKind.Text, uint32Bytes(bytes.length));
  await stream.write(bytes);
}

export interface SocketFragment {
  readonly bytes: Uint8Array;
  readonly binary: boolean;
  /** The size of the complete message. */
  readonly size: number;
  readonly last: boolean;
}

/** Reads WebSocket messages in parts of at most one frame, so that a caller need not keep them. */
export async function readSocketFragments(
  stream: HubStream,
  onFragment: (fragment: SocketFragment) => Promise<void>,
  onHead: (head: Record<string, unknown>) => void,
) {
  let message: { readonly size: number; readonly binary: boolean } | undefined;
  let left = 0;
  for await (const { kind, payload } of stream) {
    if (kind === FrameKind.Head) {
      const head = readJson(payload);
      if (isRecord(head)) onHead(head);
    } else if ((kind === FrameKind.Text || kind === FrameKind.Binary) && !message) {
      left = readUint32(payload);
      if (left > MAX_SOCKET_MESSAGE) throw new Error("The WebSocket message is too large.");
      const binary = kind === FrameKind.Binary;
      if (left > 0) message = { size: left, binary };
      else await onFragment({ bytes: new Uint8Array(), binary, size: 0, last: true });
    } else if (kind === FrameKind.Data && message && payload.length > 0 && payload.length <= left) {
      left -= payload.length;
      await onFragment({ ...message, bytes: payload, last: left === 0 });
      if (left === 0) message = undefined;
    } else throw new Error("Invalid hub WebSocket data.");
  }
  if (message) throw new Error("The hub WebSocket message is not complete.");
}
