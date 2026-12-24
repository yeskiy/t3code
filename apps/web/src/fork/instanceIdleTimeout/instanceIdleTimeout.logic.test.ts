import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  normalizeForkInstanceIdleTimeoutMinutes,
  withForkInstanceIdleTimeoutMinutes,
} from "./instanceIdleTimeout.logic";

describe("normalizeForkInstanceIdleTimeoutMinutes", () => {
  it("maps an empty field to undefined", () => {
    expect(normalizeForkInstanceIdleTimeoutMinutes(null)).toBeUndefined();
    expect(normalizeForkInstanceIdleTimeoutMinutes(Number.NaN)).toBeUndefined();
  });

  it.each([
    [1, 1],
    [45, 45],
    [12.6, 13],
    [0, 1],
    [-5, 1],
    [5000, 1440],
  ])("normalizes %p to %i minutes", (raw, expected) => {
    expect(normalizeForkInstanceIdleTimeoutMinutes(raw)).toBe(expected);
  });
});

describe("withForkInstanceIdleTimeoutMinutes", () => {
  it("sets and clears idleTimeoutMinutes while preserving other envelope fields", () => {
    const base: ProviderInstanceConfig = {
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
    };

    const updated = withForkInstanceIdleTimeoutMinutes(base, 30);
    expect(updated).toEqual({
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      idleTimeoutMinutes: 30,
    });

    const cleared = withForkInstanceIdleTimeoutMinutes(updated, undefined);
    expect(cleared).toEqual(base);
    expect("idleTimeoutMinutes" in cleared).toBe(false);
  });
});
