/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { AuthAccessSnapshot } from "@t3tools/contracts/auth";
import {
  FORK_HUB_SECRET_PATTERN,
  ForkHubError,
  type ForkHubPairResult,
  type ForkHubStatus,
  type ForkHubUpdateInput,
} from "@t3tools/contracts/forkHub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const POLICY_TEXT = "Your organization does not allow remote devices. Ask your administrator";

export const HUB_PROBLEM_TEXT: Readonly<Record<NonNullable<ForkHubStatus["problem"]>, string>> = {
  refused:
    "The hub refused this PC. Make a new secret for this PC on the hub, then paste it below and save",
  unreachable:
    "This PC cannot reach the hub. Check the address, and check that the hub is running. This PC tries again by itself",
  policy: POLICY_TEXT,
  storage:
    "The hub connection stopped. Restart T3 Code on this PC. If this text stays, forget this hub and set it up again",
  "no-listener":
    "The hub cannot use the host address that T3 Code has on this PC. Start T3 Code with the host 127.0.0.1",
};

export const HUB_ERROR_TEXT: Readonly<Record<ForkHubError["reason"], string>> = {
  address:
    "This address is not valid. Enter only the address of the hub, for example https://hub.example.com",
  secret: "Paste the secret that this hub made for this PC. It starts with t3pc_",
  storage: "This PC could not save the change. Check the free disk space, then try again",
  "not-connected": "This PC is not connected to the hub. Wait for Connected, then try again",
  policy: POLICY_TEXT,
  permissions: "This device cannot add a phone. Open T3 Code on the PC itself, then try again",
  registration: "This PC cannot send alerts through the hub yet. Update T3 Code on the PC",
};

const NO_ANSWER_TEXT = "This PC did not answer. Check the connection to it, then try again";
const isHubError = Schema.is(ForkHubError);

/** A fixed text for each error, so that no part of the request can reach the page. */
export const hubErrorText = (error: unknown) =>
  isHubError(error) ? HUB_ERROR_TEXT[error.reason] : NO_ANSWER_TEXT;

export function hubStatusText(status: ForkHubStatus): string {
  if (status.problem !== null) return HUB_PROBLEM_TEXT[status.problem];
  switch (status.phase) {
    case "off":
      return status.hasSecret
        ? "Off. Your phones cannot reach this PC through the hub"
        : "Not set up. Enter the address and the secret from your hub";
    case "connected":
      return "Connected. Your phones can reach this PC";
    case "connecting":
    case "waiting":
    case "error":
      return "Connecting to the hub";
  }
}

/** Gives the input for a save, or the text that says what is missing. */
export function hubSaveInput(
  draft: { readonly address: string; readonly secret: string },
  saved: ForkHubStatus,
): ForkHubUpdateInput | string {
  const hubUrl = draft.address.trim().replace(/\/+$/, "");
  const secret = draft.secret.trim();
  if (hubUrl === "") return HUB_ERROR_TEXT.address;
  if (secret === "" ? !saved.hasSecret || hubUrl !== saved.hubUrl : !isSecret(secret))
    return HUB_ERROR_TEXT.secret;
  return {
    hubUrl,
    enabled: saved.enabled || !saved.hasSecret,
    ...(secret === "" ? {} : { secret: Redacted.make(secret) }),
  };
}

const isSecret = (value: string) => FORK_HUB_SECRET_PATTERN.test(value);

export interface HubPairingCode {
  readonly id: string;
  readonly url: string;
  readonly expiresAtMs: number;
  /** The sessions before the code, or null when this client cannot read the list. */
  readonly sessionsBefore: ReadonlySet<string> | null;
  /** The code was in the list of open links. */
  readonly listed: boolean;
}

export const hubPairingCode = (
  result: ForkHubPairResult,
  access: AuthAccessSnapshot | null,
): HubPairingCode => ({
  id: result.id,
  url: result.url,
  expiresAtMs: result.expiresAt.epochMilliseconds,
  sessionsBefore: access && new Set(access.clientSessions.map(({ sessionId }) => sessionId)),
  listed: false,
});

/** A used code leaves the list of open links, and the phone gets a new session. */
export function hubPairingOutcome(
  code: HubPairingCode,
  access: AuthAccessSnapshot | null,
  nowMs: number,
): "open" | "listed" | "added" | "expired" | "ended" {
  const { sessionsBefore } = code;
  if (code.expiresAtMs <= nowMs) return "expired";
  if (access === null || sessionsBefore === null) return "open";
  if (access.pairingLinks.some(({ id }) => id === code.id)) return "listed";
  if (access.clientSessions.some(({ sessionId }) => !sessionsBefore.has(sessionId))) return "added";
  return code.listed ? "ended" : "open";
}
