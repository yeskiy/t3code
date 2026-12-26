import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessReadScope, type AuthAccessSnapshot } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkHubPairResult } from "@t3tools/contracts/forkHub";
import { useEffect, useRef, useState } from "react";

import { useNowSecond } from "~/hooks/useNowSecond";
import { useStableCallback } from "~/hooks/useStableCallback";
import { authEnvironment } from "~/state/auth";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  type HubPairingCode,
  hubErrorText,
  hubPairingCode,
  hubPairingOutcome,
} from "./forkHub.logic";
import { forkHubPair } from "./forkHubRpc";

export type ForkHubPairing =
  | { readonly kind: "closed" | "creating" | "expired" | "added" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "open" | "ended"; readonly code: HubPairingCode };

interface PairingSource {
  /** Null while this client cannot read the lists of links and sessions. */
  readonly access: AuthAccessSnapshot | null;
  readonly nowMs: number;
  /** Gives null when the request was interrupted. */
  readonly pair: () => Promise<ForkHubPairResult | { readonly message: string } | null>;
  readonly revoke: (id: string) => void;
}

export function useForkHubPairing(environmentId: EnvironmentId) {
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const changes = useEnvironmentQuery(
    canRead ? authEnvironment.accessChanges({ environmentId, input: null }) : null,
  ).data;
  const nowMs = toServerClock(environmentId, useNowSecond());
  const pair = useAtomCommand(forkHubPair, { reportFailure: false });
  const revoke = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  return useHubPairingState({
    access: changes?.type === "snapshot" ? changes.payload : null,
    nowMs,
    pair: async () => {
      const result = await pair({ environmentId, input: {} });
      if (result._tag === "Success") return result.value;
      return isAtomCommandInterrupted(result)
        ? null
        : { message: hubErrorText(squashAtomCommandFailure(result)) };
    },
    revoke: (id) => void revoke({ environmentId, input: { id } }),
  });
}

/** Creates a one-time code, follows its use, and revokes it when the page no longer shows it. */
export function useHubPairingState(source: PairingSource) {
  const { access, nowMs, pair } = source;
  const [pairing, setPairing] = useState<ForkHubPairing>({ kind: "closed" });
  const attempt = useRef(0);
  const revoke = useStableCallback(source.revoke);

  if (pairing.kind === "open" || pairing.kind === "ended") {
    const { kind, code } = pairing;
    const outcome = hubPairingOutcome(code, access, nowMs);
    if (outcome === "added" || outcome === "expired") setPairing({ kind: outcome });
    else if (outcome === "listed" && !code.listed)
      setPairing({ kind, code: { ...code, listed: true } });
    // The server can report the used code before the new session, so this state keeps the rest.
    else if (outcome === "ended" && kind === "open")
      setPairing({ kind: "ended", code: { ...code, url: "" } });
  }

  const openId = pairing.kind === "open" ? pairing.code.id : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The server keeps the code open until someone revokes it.
  useEffect(() => (openId === null ? undefined : () => revoke(openId)), [openId, revoke]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A code that arrives after the unmount must be revoked.
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  const create = async () => {
    attempt.current += 1;
    const current = attempt.current;
    setPairing({ kind: "creating" });
    const result = await pair();
    if (current !== attempt.current) {
      if (result !== null && "id" in result) revoke(result.id);
    } else if (result === null) setPairing({ kind: "closed" });
    else if ("id" in result) setPairing({ kind: "open", code: hubPairingCode(result, access) });
    else setPairing({ kind: "failed", message: result.message });
  };
  const close = () => {
    attempt.current += 1;
    setPairing({ kind: "closed" });
  };
  return { pairing, nowMs, create, close };
}
