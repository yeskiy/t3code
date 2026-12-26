import { setForkHubNativeUrl } from "@t3tools/client-runtime/fork-hub";
import { EncryptedHubClient } from "@t3tools/fork-hub-transport/client";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";

import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "../../lib/foundation-fast-refresh";
import { createPhoneKey } from "./createPhoneKey";
import { hubBridge } from "./hubBridge";
import { hubBuild, type HubBuild, saveHubBuild } from "./hubBuild";
import { createHubFetch } from "./hubFetch";
import { watchHubChannels } from "./hubResume";
import { hubSessionToken } from "./hubSession";
import { installRandomValues } from "./randomValues";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

const nativeFetch = globalThis.fetch;
const NativeWebSocket = globalThis.WebSocket;

saveHubBuild((Constants.expoConfig?.extra?.forkHub as HubBuild | undefined) ?? null);

export const hubPhoneKey = createPhoneKey(SecureStore);

export const hubClient = new EncryptedHubClient({
  session: hubSessionToken,
  identity: hubPhoneKey,
  socketFactory: (url) => new NativeWebSocket(url),
});

function install() {
  installRandomValues();
  setForkHubNativeUrl(hubBridge.nativeUrl);
  globalThis.fetch = createHubFetch(hubClient, nativeFetch);
  // A subclass breaks the native sockets of React Native, a proxy does not.
  globalThis.WebSocket = new Proxy(NativeWebSocket, {
    construct: (Native, args: ConstructorParameters<typeof WebSocket>) =>
      hubClient.routeForUrl(String(args[0]))
        ? hubClient.socket(String(args[0]), args[1])
        : Reflect.construct(Native, args),
  });
  const stopWatching = watchHubChannels(hubClient);
  return () => {
    stopWatching();
    globalThis.fetch = nativeFetch;
    globalThis.WebSocket = NativeWebSocket;
    hubClient.dispose();
  };
}

if (hubBuild())
  disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, install());
