// Adapted from njzydark/t3code (MIT). See NOTICE.md.
import type { EncryptedHubClient, HubWebSocket } from "./client.ts";
import { base64ToBytes, bytesToBase64, virtualHubOrigin } from "./protocol.ts";

export interface LocalHubRequest {
  readonly id: string;
  readonly route: string;
  readonly method: string;
  readonly path: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly websocket: boolean;
}

/** The native listener of the phone. It moves bytes as base64. */
export interface LocalHubBridge {
  start(route: string): Promise<number>;
  stop(route: string): Promise<void>;
  read(id: string): Promise<string | null>;
  respond(id: string, status: number, headers: string[][]): Promise<void>;
  write(id: string, base64: string): Promise<void>;
  finish(id: string): Promise<void>;
  close(id: string): void;
  upgrade(id: string, protocol: string): Promise<void>;
  readSocket(id: string): Promise<{ data: string; binary: boolean } | null>;
  writeSocket(id: string, base64: string, binary: boolean): Promise<void>;
}

/** Serves one request of the native listener over the encrypted connection. */
export async function serveLocalHubRequest(
  client: EncryptedHubClient,
  bridge: LocalHubBridge,
  request: LocalHubRequest,
  signal: AbortSignal,
): Promise<void> {
  if (!request.path.startsWith("/")) throw new Error("The local request path is not valid.");
  const url = virtualHubOrigin(request.route) + request.path;
  const headers = new Headers(request.headers.map(([name, value]) => [name, value]));
  try {
    await (request.websocket
      ? serveSocket(client, bridge, request.id, url.replace(/^https/, "wss"), headers, signal)
      : serveHttp(client, bridge, request, url, headers, signal));
  } finally {
    bridge.close(request.id);
  }
}

async function* uploadChunks(bridge: LocalHubBridge, id: string) {
  for (;;) {
    const chunk = await bridge.read(id);
    if (chunk === null) return;
    yield base64ToBytes(chunk);
  }
}

async function serveHttp(
  client: EncryptedHubClient,
  bridge: LocalHubBridge,
  { id, method }: LocalHubRequest,
  url: string,
  headers: Headers,
  signal: AbortSignal,
) {
  const response = await client.request({
    url,
    method,
    headers,
    body: ["GET", "HEAD"].includes(method) ? null : uploadChunks(bridge, id),
    signal,
  });
  const reader = response.body?.getReader();
  try {
    await bridge.respond(id, response.status, [...response.headers]);
    for (;;) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) break;
      await bridge.write(id, bytesToBase64(chunk.value));
    }
    await bridge.finish(id);
  } finally {
    await reader?.cancel().catch(() => {});
  }
}

async function serveSocket(
  client: EncryptedHubClient,
  bridge: LocalHubBridge,
  id: string,
  url: string,
  headers: Headers,
  signal: AbortSignal,
) {
  const protocols = (headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const socket = client.socket(url, protocols);
  const abort = () => {
    socket.close();
    bridge.close(id);
  };
  const upgrading = new Promise<void>((resolve, reject) => {
    socket.onopen = () => void bridge.upgrade(id, socket.protocol).then(resolve, reject);
    socket.addEventListener("close", () => reject(new Error("The hub WebSocket is closed.")));
  });
  void upgrading.catch(() => {});
  socket.consumeMessages(async (bytes, binary) => {
    await upgrading;
    await bridge.writeSocket(id, bytesToBase64(bytes), binary);
  });
  let refusal: Promise<void> | undefined;
  socket.addEventListener("rejection", (event) => {
    const { status, headers: list } = event as Event & { status: unknown; headers: string[][] };
    refusal = bridge
      .respond(id, typeof status === "number" ? status : 502, list)
      .then(() => bridge.finish(id));
    void refusal.catch(() => {});
  });
  const closed = new Promise<void>((resolve) => {
    socket.onclose = () => resolve();
  });
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    await upgrading;
    // The native side can wait for its next message after the hub side closed.
    await Promise.race([sendLocalMessages(bridge, id, socket), closed]);
    socket.close();
    await closed;
  } catch (error) {
    if (!refusal) throw error;
    await refusal;
  } finally {
    signal.removeEventListener("abort", abort);
    socket.close();
  }
}

async function sendLocalMessages(bridge: LocalHubBridge, id: string, socket: HubWebSocket) {
  for (;;) {
    const message = await bridge.readSocket(id);
    if (!message) return;
    const bytes = base64ToBytes(message.data);
    socket.send(message.binary ? bytes : new TextDecoder().decode(bytes));
    await socket.flushed();
  }
}
