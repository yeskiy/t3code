import { HubGateway } from "@t3tools/client-runtime/fork-hub";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";
import { createHubGateway, type HubState } from "./createHubGateway";
import { hubBridge } from "./hubBridge";
import { hubBuild } from "./hubBuild";
import { hubClient, hubPhoneKey } from "./hubNetwork";

/** The state of the hub itself. An offline PC does not change it. */
export const hubStateAtom = Atom.make<HubState>("ok").pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:hub-state"),
);

/** Loads the encryption and the phone key, which can take seconds on the first use. */
export const prepareHub = async () => {
  await Promise.all([import("@t3tools/fork-hub-transport/secure"), hubPhoneKey()]);
};

const build = hubBuild();

/** A build without the fork identity keeps the default, which refuses each hub address. */
export const hubGateway = build
  ? createHubGateway({
      transport: hubClient,
      hubUrl: build.url,
      prepare: prepareHub,
      onState: (state) => appAtomRegistry.set(hubStateAtom, state),
      bridge: hubBridge,
    })
  : HubGateway.defaultValue();
