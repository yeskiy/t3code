import type { EncryptedHubClient } from "@t3tools/fork-hub-transport/client";
import {
  type LocalHubBridge,
  type LocalHubRequest,
  serveLocalHubRequest,
} from "@t3tools/fork-hub-transport/local-bridge";
import { hubRouteFromUrl } from "@t3tools/fork-hub-transport/protocol";

interface Subscription {
  readonly remove: () => void;
}

/** The loopback listeners in `modules/t3-fork-hub`. A listener keeps its address until the app ends. */
export interface NativeHubBridge extends LocalHubBridge {
  /** Starts to serve a PC, and gives `http://127.0.0.1:<port>/<secret>/<number>`. */
  open(route: string): Promise<string>;
  /** Ends the running requests of a PC and refuses new ones. */
  pause(route: string): void;
  addListener(event: "request", listener: (request: LocalHubRequest) => void): Subscription;
  addListener(event: "closed", listener: (request: { readonly id: string }) => void): Subscription;
}

/** Serves the addresses that native code loads. Without a listener, each of them fails to resolve. */
export function createHubBridge(native: NativeHubBridge | null, client: EncryptedHubClient) {
  const bases = new Map<string, string>();
  const running = new Map<string, AbortController>();
  const serve = (request: LocalHubRequest) => {
    if (!native) return;
    const controller = new AbortController();
    running.set(request.id, controller);
    // The local client sees a closed connection. The error can hold an address, so no log gets it.
    void serveLocalHubRequest(client, native, request, controller.signal)
      .catch(() => {})
      .then(() => running.delete(request.id));
  };
  return {
    /** Takes the requests of the listeners until the result runs. */
    start(): () => void {
      const requests = native?.addListener("request", serve);
      const closed = native?.addListener("closed", ({ id }) => running.get(id)?.abort());
      return () => {
        requests?.remove();
        closed?.remove();
        bases.forEach((_base, route) => native?.pause(route));
      };
    },
    /** A PC without a listener stays connected. Only its images and videos fail. */
    async open(route: string): Promise<void> {
      const base = await native?.open(route).catch(() => null);
      if (base) bases.set(route, base);
    },
    /** The addresses stay valid, so a view keeps its images after a reconnect. */
    close(route: string): void {
      if (bases.has(route)) native?.pause(route);
    },
    /** Native code sends the host name to the DNS server and writes it to the log. */
    nativeUrl(value: string): string {
      const route = hubRouteFromUrl(value);
      if (!route) return value;
      const origin = new URL(value).origin;
      const base = bases.get(route);
      if (!base) return value.replace(`${route}.t3-hub.invalid`, "t3-hub.invalid");
      return (
        (value.startsWith("wss:") ? base.replace(/^http/, "ws") : base) + value.slice(origin.length)
      );
    },
  };
}
