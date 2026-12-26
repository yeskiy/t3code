import type { ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import * as Linking from "expo-linking";
import { AppState } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { appAtomRegistry } from "../../state/atom-registry";
import { receiveHubSignIn } from "./hubAccount";
import { hubBuild } from "./hubBuild";
import { isHubLink } from "./hubLinks";
import { pairingLinkAtom } from "./hubPairing";
import { hubSession, hubSessionAtom } from "./hubSession";

const FORM_ROUTES = ["ConnectionsNew", "SettingsEnvironmentNew"];

/** Puts a pairing link into the form. The user must press Connect, because a web page can open it. */
function openPairingLink(url: string) {
  if (!/^[^:]+:\/\/hub-pair/i.test(url)) return;
  appAtomRegistry.set(pairingLinkAtom, url);
  whenRootNavigationReady(() => {
    if (!FORM_ROUTES.includes(rootNavigationRef.getCurrentRoute()?.name ?? ""))
      rootNavigationRef.navigate("ConnectionsNew", { mode: "direct" });
  });
}

/** Gives each kind of hub link to its owner. The link holds a code, so nothing else gets it. */
const openHubLink = (url: string) =>
  /^[^:]+:\/\/hub-auth/i.test(url) ? void receiveHubSignIn(url) : openPairingLink(url);

const isHubEntry = ({ profile }: ConnectionCatalogEntry) => {
  const saved = Option.getOrNull(profile);
  return saved?._tag === "BearerConnectionProfile" && saved.hub !== undefined;
};

/** After a sign-in, or when the user tries again, each saved PC of the hub connects. */
export function reconnectHubPcs() {
  appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.forEach((entry, id) => {
    if (entry.enabled && isHubEntry(entry))
      void runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, id, {
        reportFailure: false,
      });
  });
}

/** Takes the link that started the activity. A reload or a later return must not open it again. */
async function takeStartLink() {
  const url = await Linking.getInitialURL();
  if (!url || !isHubLink(url)) return;
  Linking.clearInitialURL();
  await consumeAndroidLaunchIntent("url");
  openHubLink(url);
}

/** Starts the hub services that live as long as the app. */
export function installHubRuntime(): () => void {
  if (!hubBuild()) return () => {};
  const readStartLink = () => void takeStartLink().catch(() => {});
  readStartLink();
  const seen = { session: appAtomRegistry.get(hubSessionAtom) };
  const signIns = appAtomRegistry.subscribe(hubSessionAtom, (state) => {
    if (state === "signed-in" && seen.session === "signed-out") reconnectHubPcs();
    seen.session = state;
  });
  void hubSession.token();
  const links = Linking.addEventListener("url", ({ url }) => {
    if (isHubLink(url)) openHubLink(url);
  });
  // After Back, a link starts a new activity in the running app and gives no `url` event.
  const activity = AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    readStartLink();
    // A session near its end gets a new one.
    void hubSession.token();
  });
  return () => {
    signIns();
    links.remove();
    activity.remove();
  };
}
