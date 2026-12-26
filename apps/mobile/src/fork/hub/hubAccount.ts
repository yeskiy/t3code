import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";
import { createHubSignIn, type HubSignInResult } from "./createHubSignIn";
import { HubAuthError } from "./hubAuth";
import { hubBuild } from "./hubBuild";
import { hubStateAtom } from "./hubGateway";
import { hubClient } from "./hubNetwork";
import { hubAuth, hubSession, hubSessionAtom } from "./hubSession";

const SIGN_OUT_LIMIT = 5_000;

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => void setTimeout(resolve, milliseconds));

async function openBrowser(start: string, redirect: string) {
  try {
    // The helper activity of Expo shows an old tab again, and "recents" keeps the tab open
    // while the user takes a code from another app.
    const result = await WebBrowser.openAuthSessionAsync(start, redirect, {
      useProxyActivity: false,
      showInRecents: true,
    });
    return result.type === "success" ? result.url : null;
  } catch {
    throw new HubAuthError("no-browser");
  }
}

const signIn = createHubSignIn({
  hubUrl: hubBuild()?.url ?? "https://hub.invalid",
  redirect: `${hubBuild()?.scheme}://hub-auth`,
  randomBytes: Crypto.getRandomBytes,
  sha256: async (bytes) =>
    new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new Uint8Array(bytes))),
  checkStart: (start) => hubAuth().checkStart(start),
  openBrowser,
  exchange: (code, verifier) => hubAuth().exchange(code, verifier),
  save: hubSession.save,
  wait,
});

/** The sign-in that runs, and the text of the last failure. All screens show the same one. */
export const hubSignInAtom = Atom.make<{ readonly busy: boolean; readonly error: string | null }>({
  busy: false,
  error: null,
}).pipe(Atom.keepAlive, Atom.withLabel("fork:hub-sign-in"));

const show = (busy: boolean, error: unknown = null) =>
  appAtomRegistry.set(hubSignInAtom, {
    busy,
    error:
      error === null
        ? null
        : (error instanceof HubAuthError ? error : new HubAuthError("refused")).message,
  });

const settle = (result: Promise<HubSignInResult>) =>
  result.then(
    () => show(false),
    (error: unknown) => show(false, error),
  );

export async function signInToHub(): Promise<void> {
  if (appAtomRegistry.get(hubSignInAtom).busy) return;
  show(true);
  await settle(signIn.signIn());
}

/** Takes each return link of the sign-in. After a restart of the app the verifier is gone. */
export async function receiveHubSignIn(link: string): Promise<void> {
  const result = signIn.receive(link);
  if (result) return settle(result);
  await hubSession.token();
  if (
    appAtomRegistry.get(hubSessionAtom) === "signed-out" &&
    !appAtomRegistry.get(hubSignInAtom).busy
  )
    show(false, new HubAuthError("unfinished"));
}

const signOutHandlers = new Set<() => Promise<void>>();

/** Runs before the session goes away, for example to end the alerts. */
export function onHubSignOut(handler: () => Promise<void>): () => void {
  signOutHandlers.add(handler);
  return () => void signOutHandlers.delete(handler);
}

/** Ends the session and each connection. The saved PCs stay. It rejects when the phone keeps it. */
export async function signOutOfHub(): Promise<void> {
  await Promise.race([
    Promise.allSettled([...signOutHandlers].map((handler) => handler())),
    wait(SIGN_OUT_LIMIT),
  ]);
  try {
    await hubSession.clear();
  } finally {
    hubClient.dispose();
    show(false);
    appAtomRegistry.set(hubStateAtom, "ok");
  }
}
