import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { FORK_SESSION_IMPORT_WS_METHODS } from "@t3tools/contracts";
import * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "~/connection/runtime";
import { type ForkCatalogState, emptyCatalogState, reduceCatalogEvent } from "./catalog.logic";

export const forkSessionCatalog = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:fork:session-import:catalog",
    tag: FORK_SESSION_IMPORT_WS_METHODS.catalog,
    completeWhen: (state: ForkCatalogState) => state.done !== null,
    completedTtlMs: 5 * 60_000,
    transform: (events) => events.pipe(Stream.scan(() => emptyCatalogState, reduceCatalogEvent)),
  },
);

export const forkSessionResolve = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:session-import:resolve",
  tag: FORK_SESSION_IMPORT_WS_METHODS.resolve,
});

export const forkSessionRun = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:session-import:run",
  tag: FORK_SESSION_IMPORT_WS_METHODS.run,
});
