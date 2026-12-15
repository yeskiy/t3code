import { describe, expect, it } from "vite-plus/test";

import {
  formatForkAgentDefault,
  formatForkAgentRun,
  formatForkAgentTextSize,
  forkAgentLimitLabels,
  EMPTY_FORK_AGENT_DRAFT,
  forkAgentRoleOwners,
  validateForkAgentDraft,
} from "./delegationAgents.logic";

describe("forkAgentLimitLabels", () => {
  it("names each limit in plain words", () => {
    expect(forkAgentLimitLabels(["read-only", "no-delegation"])).toEqual([
      "read-only",
      "cannot delegate",
    ]);
    expect(forkAgentLimitLabels([])).toEqual([]);
  });
});

describe("formatForkAgentTextSize", () => {
  it("shows bytes under 1 KB and one decimal in KB above it", () => {
    expect(formatForkAgentTextSize(512)).toBe("512 B");
    expect(formatForkAgentTextSize(13_517)).toBe("13.2 KB");
    expect(formatForkAgentTextSize(1024)).toBe("1.0 KB");
  });
});

describe("formatForkAgentDefault", () => {
  it("joins the driver, the model, and the effort that are set", () => {
    expect(
      formatForkAgentDefault({ driver: "claudeAgent", model: "claude-opus-5-5", effort: "high" }),
    ).toBe("claudeAgent: claude-opus-5-5, effort high");
    expect(formatForkAgentDefault({ driver: "codex", model: "gpt-5" })).toBe("codex: gpt-5");
    expect(formatForkAgentDefault({ driver: "codex", effort: "low" })).toBe(
      "codex: provider model, effort low",
    );
  });
});

describe("formatForkAgentRun", () => {
  it("names the model and driver the child runs with now", () => {
    expect(formatForkAgentRun({ driver: "claudeAgent", model: "claude-sonnet-5-5" })).toBe(
      "claude-sonnet-5-5 (claudeAgent)",
    );
    expect(formatForkAgentRun({ model: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
    expect(formatForkAgentRun({})).toBeNull();
  });
});

describe("validateForkAgentDraft", () => {
  const valid = { ...EMPTY_FORK_AGENT_DRAFT, name: "tester" };

  it("accepts a valid draft", () => {
    expect(validateForkAgentDraft(valid, { takenNames: ["worker"] })).toEqual({});
  });

  it("reports a bad or taken name, repeated drivers or skills, and a large body", () => {
    expect(validateForkAgentDraft({ ...valid, name: "Tester" }, { takenNames: [] }).name).toBe(
      "Use 1 to 40 lowercase letters, digits, or hyphens, starting with a letter",
    );
    expect(validateForkAgentDraft(valid, { takenNames: ["tester"] }).name).toBe(
      "An agent named tester already exists",
    );
    expect(
      validateForkAgentDraft(
        {
          ...valid,
          defaults: [{ driver: "codex" }, { driver: "codex" }],
          skills: ["a", "a"],
          body: "x".repeat(32 * 1024 + 1),
        },
        { takenNames: [] },
      ),
    ).toEqual({
      defaults: "Use each driver once",
      skills: "Each skill can appear once",
      body: "The instructions are 32.0 KB. The limit is 32 KB",
    });
    expect(
      validateForkAgentDraft({ ...valid, defaults: [{ driver: "" }] }, { takenNames: [] }).defaults,
    ).toBe("Pick a driver for each model default");
  });
});

describe("forkAgentRoleOwners", () => {
  it("maps the roles of the other agents to their names", () => {
    const agent = (name: string, roles: ReadonlyArray<string>) => ({
      name,
      description: "",
      roles,
      limits: [],
      skills: [],
      defaults: [],
    });
    expect([...forkAgentRoleOwners([agent("a", ["research"]), agent("b", ["test"])], "b")]).toEqual(
      [["research", "a"]],
    );
  });
});
