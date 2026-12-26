import { expect, it } from "vite-plus/test";

import { presentConnectionDiagnosis } from "../../connection/diagnosis.ts";
import { AVAILABLE_CONNECTION_STATE } from "../../connection/model.ts";
import { type HubFailure, hubConnectionError } from "./gateway.ts";

const diagnose = (failure: HubFailure, network: "online" | "offline" = "online") => {
  const lastFailure = hubConnectionError(failure);
  const blocked = lastFailure._tag === "ConnectionBlockedError";
  return presentConnectionDiagnosis({
    hostLabel: "Studio PC",
    via: "direct",
    state: {
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network,
      phase: blocked ? "blocked" : "backoff",
      attempt: 2,
      lastFailure,
    },
  });
};

it.each([
  ["sign-in", "Sign in to the hub again.", null],
  ["pc-offline", "This PC is offline or not connected to the hub.", 2],
  ["unreachable", "Cannot reach the hub.", 2],
  ["wrong-pc", "This PC has a different key. If you reset it, scan its QR code again.", null],
] as const)(
  "names the hub failure %s in place of a fault of the PC",
  (failure, headline, retry) => {
    expect(diagnose(failure)).toMatchObject({ headline, retryAttempt: retry, hops: [] });
  },
);

it("says that the phone is offline without a network", () => {
  expect(diagnose("unreachable", "offline")?.headline).toBe("This device is offline");
});
