import type { AuthAccessSnapshot } from "@t3tools/contracts/auth";
import { ForkHubError, type ForkHubStatus } from "@t3tools/contracts/forkHub";
import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vite-plus/test";

import {
  HUB_ERROR_TEXT,
  type HubPairingCode,
  hubErrorText,
  hubPairingOutcome,
  hubSaveInput,
} from "./forkHub.logic";

const SECRET = `t3pc_${"a".repeat(32)}_${"b".repeat(64)}`;
const HUB = "https://hub.example.test";
const saved: ForkHubStatus = {
  hubUrl: HUB,
  enabled: false,
  hasSecret: true,
  phase: "off",
  problem: null,
};
const empty: ForkHubStatus = { ...saved, hubUrl: "", hasSecret: false };

describe("hubSaveInput", () => {
  it("turns the hub on at the first save, and hides the secret", () => {
    const input = hubSaveInput({ address: ` ${HUB}/ `, secret: ` ${SECRET}\n` }, empty);
    if (typeof input === "string") throw new Error(input);
    expect(input).toMatchObject({ hubUrl: HUB, enabled: true });
    expect(Redacted.value(input.secret!)).toBe(SECRET);
    expect(JSON.stringify(input)).not.toContain(SECRET);
  });

  it.each([
    ["no secret at the first save", { address: HUB, secret: "" }, empty],
    ["a new address without its secret", { address: `${HUB}:8443`, secret: "" }, saved],
    ["a part of a secret", { address: HUB, secret: SECRET.slice(0, 50) }, saved],
  ])("asks for the secret: %s", (_name, draft, status) => {
    expect(hubSaveInput(draft, status)).toBe(HUB_ERROR_TEXT.secret);
  });
});

describe("hubErrorText", () => {
  it("never shows the text of an unknown error", () => {
    expect(hubErrorText(new Error(`failed with ${SECRET}`))).not.toContain(SECRET);
    expect(hubErrorText(new ForkHubError({ reason: "secret" }))).toBe(HUB_ERROR_TEXT.secret);
  });
});

describe("hubPairingOutcome", () => {
  const code: HubPairingCode = {
    id: "link",
    url: "t3fork://hub-pair#x",
    expiresAtMs: 1_000,
    sessionsBefore: new Set(["old"]),
    listed: true,
  };
  const access = (links: ReadonlyArray<string>, sessions: ReadonlyArray<string>) =>
    ({
      pairingLinks: links.map((id) => ({ id })),
      clientSessions: sessions.map((sessionId) => ({ sessionId })),
    }) as unknown as AuthAccessSnapshot;

  it.each([
    ["listed", code, access(["link"], ["old", "new"]), 0],
    ["added", code, access([], ["old", "new"]), 0],
    ["ended", code, access([], ["old"]), 0],
    ["open", { ...code, listed: false }, access([], ["old"]), 0],
    ["open", code, null, 0],
    ["expired", code, access(["link"], ["old"]), 1_000],
    ["expired", code, null, 1_000],
  ] as const)("is %s", (outcome, current, snapshot, nowMs) => {
    expect(hubPairingOutcome(current, snapshot, nowMs)).toBe(outcome);
  });
});
