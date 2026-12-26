import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { FORK_HUB_WS_METHODS } from "@t3tools/contracts/forkHub";

import { connectionAtomRuntime } from "~/connection/runtime";

export const forkHubStatus = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork:hub:status",
  tag: FORK_HUB_WS_METHODS.status,
});

export const forkHubUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:hub:update",
  tag: FORK_HUB_WS_METHODS.update,
});

export const forkHubForget = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:hub:forget",
  tag: FORK_HUB_WS_METHODS.forget,
});

export const forkHubPair = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:hub:pair",
  tag: FORK_HUB_WS_METHODS.pair,
});
