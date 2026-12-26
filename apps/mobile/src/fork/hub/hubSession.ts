import { hubBuild } from "./hubBuild";

const isLoopback = (url: string | undefined) =>
  /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(url ?? "");

/** Gives the hub session, or null when the user must sign in. */
export async function hubSessionToken(): Promise<string | null> {
  // Only a development build with a hub on this computer takes the session from the environment.
  return __DEV__ && isLoopback(hubBuild()?.url)
    ? (process.env.EXPO_PUBLIC_FORK_HUB_DEV_SESSION ?? null)
    : null;
}
