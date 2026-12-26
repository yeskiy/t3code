// oxlint-disable effecttsgo/node-builtin-import -- A network fixture for the connector.
import * as NodeHttp from "node:http";
import * as NodeStreamConsumers from "node:stream/consumers";
import { WebSocketServer } from "ws";

import { HubChannel } from "../src/channel.ts";
import type { EncryptedHubClient } from "../src/client.ts";
import { connectHost, createNodeHubClient, type HubStreamRequest } from "../src/node.ts";
import { generateIdentity, openSocket, secureSocket } from "../src/secure.ts";
import { hubSocketUrl } from "../src/protocol.ts";
import { WebSocket } from "ws";
import { closeServer, listen, startTestBroker, type TestHub } from "./broker.testkit.ts";

export interface SeenRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
}

const LARGE = 2 * 1024 * 1024;

/** The local server of the PC. It records each request that reaches it. */
async function startLocalServer() {
  const requests: SeenRequest[] = [];
  const connections = new Set<unknown>();
  const waiting = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const http = NodeHttp.createServer((request, response) => {
    void (async () => {
      requests.push({ method: request.method!, url: request.url!, headers: request.headers });
      const { pathname } = new URL(request.url!, "http://local");
      if (pathname === "/wait") {
        response.once("close", cancelled.resolve);
        waiting.resolve();
      } else if (pathname === "/large") {
        response.writeHead(200, { "content-length": LARGE }).end(Buffer.alloc(LARGE, 23));
      } else if (pathname === "/redirect") {
        response.writeHead(302, { location: "http://127.0.0.1:1/other" }).end();
      } else if (pathname === "/early") {
        response.writeHead(413).end("too large");
      } else if (pathname === "/range") {
        response.writeHead(206, { "content-range": "bytes 1-3/5", "set-cookie": "a=b" }).end("ell");
      } else {
        const body = await NodeStreamConsumers.buffer(request);
        response.end(JSON.stringify({ size: body.length, first: body[0] ?? null }));
      }
    })();
  });
  http.on("connection", (socket) => connections.add(socket));
  http.on("upgrade", (request) =>
    requests.push({ method: request.method!, url: request.url!, headers: request.headers }),
  );
  const sockets = new WebSocketServer({
    server: http,
    verifyClient: ({ req }, done) =>
      req.url === "/refused" ? done(false, 502, "", { "x-reason": "closed-port" }) : done(true),
  });
  sockets.on("connection", (socket) => {
    socket.send("welcome");
    socket.on("message", (bytes, binary) => socket.send(bytes, { binary }));
  });
  return {
    target: await listen(http),
    requests,
    connections,
    waiting: waiting.promise,
    cancelled: cancelled.promise,
    close: async () => {
      sockets.clients.forEach((socket) => socket.terminate());
      await closeServer(http);
    },
  };
}

/** A hub, a PC with a local server, and one phone. */
export async function fixture(
  options: {
    readonly hub?: TestHub;
    readonly admit?: (request: HubStreamRequest) => 200 | 400 | 403;
  } = {},
) {
  const hub = options.hub ?? (await startTestBroker());
  const local = await startLocalServer();
  const [pc, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const address = { hubUrl: hub.url, route: hub.route, peerId: pc.peerId };
  const controller = new AbortController();
  const ready = Promise.withResolvers<{ readonly closePhone: (phone: string) => void }>();
  const admitted: HubStreamRequest[] = [];
  const statuses: number[] = [];
  const host = connectHost({
    address,
    secret: hub.secret,
    privateKey: pc.privateKey,
    target: local.target,
    signal: controller.signal,
    admit: (request) => {
      admitted.push(request);
      return options.admit?.(request) ?? 200;
    },
    onHttpStatus: (_request, status) => void statuses.push(status),
    onConnected: ready.resolve,
  });
  const control = await Promise.race([
    ready.promise,
    host.then(() => {
      throw new Error("The PC did not connect.");
    }),
  ]);
  const client: EncryptedHubClient = createNodeHubClient({
    session: async () => hub.session,
    identity: async () => phone.privateKey,
  });
  const { httpBaseUrl: base } = client.register(address);
  return {
    hub,
    local,
    address,
    phone,
    host,
    control,
    admitted,
    statuses,
    client,
    base,
    /** A phone without the checks of the client, to send hostile frames. */
    hostilePhone: async () => {
      const socket = await openSocket(
        hubSocketUrl(hub.url),
        { type: "client", v: 1, route: hub.route, session: hub.session },
        (url) => new WebSocket(url),
      );
      const { wire } = await secureSocket({
        socket,
        privateKey: phone.privateKey,
        remotePeer: pc.peerId,
        initiator: true,
        route: hub.route,
      });
      return new HubChannel(wire);
    },
    async [Symbol.asyncDispose]() {
      client.dispose();
      controller.abort();
      await host.catch(() => {});
      await local.close();
      await hub.close();
    },
  };
}
