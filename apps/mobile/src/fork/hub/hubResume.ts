import type { EncryptedHubClient } from "@t3tools/fork-hub-transport/client";
import * as Network from "expo-network";
import { AppState } from "react-native";

// A shorter pause comes from a system dialog, for example, and leaves a handshake intact.
const LONG_PAUSE = 10_000;

/** After a pause of the app or a new network, each channel must prove that it still works. */
export function watchHubChannels(client: Pick<EncryptedHubClient, "checkChannels">): () => void {
  const seen: { pausedAt: number | null; network: string | null } = {
    pausedAt: null,
    network: null,
  };
  const app = AppState.addEventListener("change", (state) => {
    if (state === "background") seen.pausedAt = Date.now();
    if (state !== "active" || seen.pausedAt === null) return;
    client.checkChannels({ restartOpening: Date.now() - seen.pausedAt >= LONG_PAUSE });
    seen.pausedAt = null;
  });
  const network = Network.addNetworkStateListener(({ type, isConnected }) => {
    const current = `${type}:${isConnected}`;
    const changed = seen.network !== null && seen.network !== current;
    seen.network = current;
    if (changed && isConnected) client.checkChannels();
  });
  return () => {
    app.remove();
    network.remove();
  };
}
