import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { applyServerSettingsPatch } from "../serverSettings.ts";

const thread = ThreadId.make("thread-1");
const work = ProviderInstanceId.make("claudeWork");

describe("forkWorkspaceGuardExceptions patch", () => {
  it("adds and removes one thread entry and keeps the others", () => {
    const added = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      forkWorkspaceGuardExceptions: {
        [thread]: [work],
        [ThreadId.make("thread-2")]: [work],
      },
    });
    expect(added.forkWorkspaceGuardExceptions).toEqual({
      "thread-1": ["claudeWork"],
      "thread-2": ["claudeWork"],
    });
    const removed = applyServerSettingsPatch(added, {
      forkWorkspaceGuardExceptions: { [thread]: null },
    });
    expect(removed.forkWorkspaceGuardExceptions).toEqual({ "thread-2": ["claudeWork"] });
  });
});
