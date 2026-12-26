// oxlint-disable effecttsgo/node-builtin-import -- A network fixture for tests without the private hub.
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import { WebSocket, WebSocketServer } from "ws";

export interface TestHub {
  readonly url: string;
  readonly route: string;
  readonly secret: string;
  readonly session: string;
  readonly close: () => Promise<void>;
}

export const randomHex = (bytes: number) => NodeCrypto.randomBytes(bytes).toString("hex");

export async function listen(server: NodeHttp.Server) {
  server.listen(0, "127.0.0.1");
  await NodeEvents.EventEmitter.once(server, "listening");
  return `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
}

export async function closeServer(server: NodeHttp.Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const READY = '{"type":"ready"}';

/** A small broker with the messages of the real hub. It checks no secret, and a session on request. */
export async function startTestBroker(
  options: {
    readonly answersPing?: boolean;
    readonly refuseApp?: number;
    readonly checksSession?: boolean;
  } = {},
) {
  const server = NodeHttp.createServer();
  const sockets = new WebSocketServer({ server, autoPong: options.answersPing ?? true });
  const hosts = new Map<string, WebSocket>();
  const waiting = new Map<string, WebSocket>();
  const registrations: Array<Record<string, unknown>> = [];
  const session = randomHex(32);
  sockets.on("connection", (socket) => {
    socket.once("message", (data: Buffer) => {
      const first = JSON.parse(data.toString()) as Record<string, string>;
      registrations.push(first);
      if (first.type === "host") {
        hosts.set(first.route!, socket);
        socket.send(READY);
      } else if (first.type === "client") {
        const host = hosts.get(first.route!);
        const signIn = options.checksSession && first.session !== session ? 4401 : undefined;
        const code = options.refuseApp ?? signIn ?? (host ? undefined : 4404);
        if (code !== undefined) return socket.close(code);
        const id = randomHex(32);
        waiting.set(id, socket);
        host?.send(JSON.stringify({ type: "session", v: 1, id, ticket: randomHex(32) }));
      } else {
        const app = waiting.get(first.id!);
        if (!app || !waiting.delete(first.id!)) return socket.close(1008);
        [[app, socket] as const, [socket, app] as const].forEach(([from, to]) => {
          from.on("message", (bytes: Buffer) => to.send(bytes));
          from.once("close", () => to.close(1000));
          from.send(READY);
        });
      }
    });
  });
  const route = randomHex(16);
  return {
    url: await listen(server),
    route,
    secret: `t3pc_${route}_${randomHex(32)}`,
    session,
    registrations,
    close: async () => {
      sockets.clients.forEach((socket) => socket.terminate());
      await closeServer(server);
    },
  };
}
