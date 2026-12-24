/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type {
  ForkAgentDetail,
  ForkAgentDraft,
  ForkAgentLimit,
  ForkAgentModelDefault,
  ForkThreadDelegationAgent,
} from "@t3tools/contracts/forkDelegationAgent";
import type { OrchestratorMcpTaskRole } from "@t3tools/contracts/orchestratorMcp";

const LIMIT_LABELS: Record<ForkAgentLimit, string> = {
  "read-only": "read-only",
  "no-delegation": "cannot delegate",
};

export const forkAgentLimitLabels = (limits: ReadonlyArray<ForkAgentLimit>): string[] =>
  limits.map((limit) => LIMIT_LABELS[limit]);

export const formatForkAgentTextSize = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;

export const formatForkAgentDefault = (preset: ForkAgentModelDefault): string =>
  `${preset.driver}: ${[
    preset.model ?? "provider model",
    ...(preset.effort === undefined ? [] : [`effort ${preset.effort}`]),
  ].join(", ")}`;

export const formatForkAgentRun = (
  run: Pick<ForkThreadDelegationAgent, "driver" | "model">,
): string | null =>
  run.model === undefined
    ? null
    : run.driver === undefined
      ? run.model
      : `${run.model} (${run.driver})`;

export const FORK_AGENT_ROLES: ReadonlyArray<OrchestratorMcpTaskRole> = [
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
];

export const FORK_AGENT_TEXT_MAX_BYTES = 32 * 1024;
const AGENT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

export type ForkAgentDraftField = "name" | "description" | "defaults" | "skills" | "body";
export type ForkAgentDraftProblems = Partial<Record<ForkAgentDraftField, string>>;

export const EMPTY_FORK_AGENT_DRAFT: ForkAgentDraft = {
  name: "",
  description: "",
  roles: [],
  limits: [],
  skills: [],
  defaults: [],
  body: "",
};

export const forkAgentDraftOf = (agent: ForkAgentDetail): ForkAgentDraft => ({
  name: agent.name,
  description: agent.description,
  ...(agent.provider === undefined ? {} : { provider: agent.provider }),
  roles: agent.roles,
  limits: agent.limits,
  skills: agent.skills,
  defaults: agent.defaults,
  body: agent.body ?? "",
});

/** The role owners among the other agents, so the editor can show a taken role. */
export const forkAgentRoleOwners = (
  agents: ReadonlyArray<ForkAgentDetail>,
  editedName: string | null,
): ReadonlyMap<string, string> =>
  new Map(
    agents
      .filter((agent) => agent.name !== editedName)
      .flatMap((agent) => agent.roles.map((role) => [role, agent.name] as const)),
  );

export function validateForkAgentDraft(
  draft: ForkAgentDraft,
  input: { readonly takenNames: ReadonlyArray<string> },
): ForkAgentDraftProblems {
  const drivers = draft.defaults.map((preset) => preset.driver.trim());
  const skills = draft.skills.map((skill) => skill.trim());
  const bodyBytes = new TextEncoder().encode(draft.body).length;
  return {
    ...(AGENT_NAME_PATTERN.test(draft.name)
      ? input.takenNames.includes(draft.name)
        ? { name: `An agent named ${draft.name} already exists` }
        : {}
      : {
          name: "Use 1 to 40 lowercase letters, digits, or hyphens, starting with a letter",
        }),
    ...(draft.description.length > 1000
      ? { description: "Keep the description under 1000 characters" }
      : {}),
    ...(drivers.some((driver) => driver === "")
      ? { defaults: "Pick a driver for each model default" }
      : new Set(drivers).size !== drivers.length
        ? { defaults: "Use each driver once" }
        : {}),
    ...(new Set(skills).size !== skills.length ? { skills: "Each skill can appear once" } : {}),
    ...(bodyBytes > FORK_AGENT_TEXT_MAX_BYTES
      ? { body: `The instructions are ${formatForkAgentTextSize(bodyBytes)}. The limit is 32 KB` }
      : {}),
  };
}
