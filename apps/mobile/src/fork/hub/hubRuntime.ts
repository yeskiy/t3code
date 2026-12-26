import * as Linking from "expo-linking";
import { AppState } from "react-native";

import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { appAtomRegistry } from "../../state/atom-registry";
import { hubBuild } from "./hubBuild";
import { isHubLink } from "./hubLinks";
import { pairingLinkAtom } from "./hubPairing";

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

/** Takes the link that started the activity. A reload or a later return must not open it again. */
async function takeStartLink() {
  const url = await Linking.getInitialURL();
  if (!url || !isHubLink(url)) return;
  Linking.clearInitialURL();
  await consumeAndroidLaunchIntent("url");
  openPairingLink(url);
}

/** Starts the hub services that live as long as the app. */
export function installHubRuntime(): () => void {
  if (!hubBuild()) return () => {};
  const readStartLink = () => void takeStartLink().catch(() => {});
  readStartLink();
  const links = Linking.addEventListener("url", ({ url }) => {
    if (isHubLink(url)) openPairingLink(url);
  });
  // After Back, a link starts a new activity in the running app and gives no `url` event.
  const activity = AppState.addEventListener("change", (state) => {
    if (state === "active") readStartLink();
  });
  return () => {
    links.remove();
    activity.remove();
  };
}
