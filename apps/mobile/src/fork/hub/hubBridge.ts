import { hubRouteFromUrl } from "@t3tools/fork-hub-transport/protocol";

/** Serves the addresses that native code loads. Without a listener, each of them fails to resolve. */
export const hubBridge = {
  open: async (_route: string): Promise<void> => {},
  close: (_route: string): void => {},
  /** Native code sends the host name to the DNS server and writes it to the log. */
  nativeUrl(value: string): string {
    const route = hubRouteFromUrl(value);
    return route ? value.replace(`${route}.t3-hub.invalid`, "t3-hub.invalid") : value;
  },
};
