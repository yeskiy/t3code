import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";
import { createHubSession, type HubSessionState } from "./createHubSession";
import { createHubAuth } from "./hubAuth";
import { hubBuild } from "./hubBuild";

export const hubSessionAtom = Atom.make<HubSessionState>("loading").pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:hub-session"),
);

/** The sign-in calls to the hub of this build. */
export const hubAuth = () =>
  createHubAuth({
    url: hubBuild()?.url ?? "https://hub.invalid",
    fetch: (url, init) => expoFetch(url, init as Parameters<typeof expoFetch>[1]),
  });

export const hubSession = createHubSession({
  store: SecureStore,
  renew: (session) => hubAuth().renew(session),
  now: Date.now,
  onState: (state) => appAtomRegistry.set(hubSessionAtom, state),
});
