import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  forkDelegationTargetRows,
  forkDelegationTargetsForMode,
  forkDelegationTargetsMode,
  toggleForkDelegationTarget,
  withForkAllowedDelegationTargets,
} from "./delegationTargets.logic";

const claudeWork = ProviderInstanceId.make("claudeWork");
const codex = ProviderInstanceId.make("codex");
const gone = ProviderInstanceId.make("gone");
const options = [
  {
    instanceId: claudeWork,
    displayName: "Claude Work",
    driver: ProviderDriverKind.make("claudeAgent"),
  },
  { instanceId: codex, displayName: "Codex", driver: ProviderDriverKind.make("codex") },
];

describe("forkDelegationTargetsMode", () => {
  it("maps unset, empty, and non-empty lists to the three modes", () => {
    expect(forkDelegationTargetsMode(undefined)).toBe("any");
    expect(forkDelegationTargetsMode([])).toBe("none");
    expect(forkDelegationTargetsMode([codex])).toBe("selected");
  });
});

describe("forkDelegationTargetsForMode", () => {
  it("stores unset for any, an empty list for none, and every instance for selected", () => {
    expect(forkDelegationTargetsForMode("any", options)).toBeUndefined();
    expect(forkDelegationTargetsForMode("none", options)).toEqual([]);
    expect(forkDelegationTargetsForMode("selected", options)).toEqual([claudeWork, codex]);
  });
});

describe("toggleForkDelegationTarget", () => {
  it("appends once and removes by id", () => {
    expect(toggleForkDelegationTarget([codex], claudeWork, true)).toEqual([codex, claudeWork]);
    expect(toggleForkDelegationTarget([codex], codex, true)).toEqual([codex]);
    expect(toggleForkDelegationTarget([codex, gone], gone, false)).toEqual([codex]);
  });
});

describe("forkDelegationTargetRows", () => {
  it("marks checked instances and lists stored ids that no longer exist", () => {
    const { rows, missing } = forkDelegationTargetRows([codex, gone], options);
    expect(rows.map((row) => [row.instanceId, row.checked])).toEqual([
      [claudeWork, false],
      [codex, true],
    ]);
    expect(missing).toEqual([gone]);
  });
});

describe("withForkAllowedDelegationTargets", () => {
  it("sets, updates, and clears allowedDelegationTargets while preserving other fields", () => {
    const base: ProviderInstanceConfig = {
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude Work",
      enabled: true,
    };

    const restricted = withForkAllowedDelegationTargets(base, [
      ProviderInstanceId.make("claudeWork"),
    ]);
    expect(restricted).toEqual({
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude Work",
      enabled: true,
      allowedDelegationTargets: [ProviderInstanceId.make("claudeWork")],
    });

    const blockedAll = withForkAllowedDelegationTargets(restricted, []);
    expect(blockedAll).toEqual({
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude Work",
      enabled: true,
      allowedDelegationTargets: [],
    });

    const cleared = withForkAllowedDelegationTargets(blockedAll, undefined);
    expect(cleared).toEqual(base);
    expect("allowedDelegationTargets" in cleared).toBe(false);
  });
});
