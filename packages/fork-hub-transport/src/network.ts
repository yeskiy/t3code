// oxlint-disable effecttsgo/global-fetch -- This boundary sends a request to the hub or to the platform.
// Adapted from njzydark/t3code (MIT). See NOTICE.md.
import { EncryptedHubClient, type HubClientOptions } from "./client.ts";
import type { HubAddress } from "./protocol.ts";

/** Routes the global `fetch` and `WebSocket` to a PC when the address belongs to one. */
export function createHubNetwork(
  options: HubClientOptions & {
    readonly endpoint?: (address: HubAddress) => Promise<string | undefined>;
    readonly interceptHttp?: boolean;
  },
) {
  const nativeFetch = globalThis.fetch;
  const NativeWebSocket = globalThis.WebSocket;
  const transport = new EncryptedHubClient({
    socketFactory: (url) => new NativeWebSocket(url),
    ...options,
  });
  const fetch: typeof globalThis.fetch = (request, init) =>
    options.interceptHttp !== false &&
    transport.routeForUrl(request instanceof Request ? request.url : String(request))
      ? transport.fetch(request, init)
      : nativeFetch(request, init);
  class RoutedWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      if (transport.routeForUrl(String(url)))
        return transport.socket(String(url), protocols) as unknown as RoutedWebSocket;
      super(url, protocols);
    }
  }
  return {
    transport,
    prepare: async (address: HubAddress) =>
      transport.register(address, await options.endpoint?.(address)),
    /** Gives a function that restores the platform globals. */
    install: () => {
      globalThis.fetch = fetch;
      globalThis.WebSocket = RoutedWebSocket;
      return () => {
        if (globalThis.fetch === fetch) globalThis.fetch = nativeFetch;
        if (globalThis.WebSocket === RoutedWebSocket) globalThis.WebSocket = NativeWebSocket;
        transport.dispose();
      };
    },
  };
}
