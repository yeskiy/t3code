import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import { ForkSessionImportError } from "@t3tools/contracts/forkSessionImport";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import {
  ClaudeSettings,
  CodexSettings,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts/settings";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { piHome, resolvePiSessionsDir } from "@t3tools/provider-pi/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveCodexHomeLayout } from "../../provider/Drivers/CodexHomeLayout.ts";
import * as ServerSettings from "../../serverSettings.ts";

const FORK_SESSION_PROVIDERS = ["claudeAgent", "codex", "pi"] as const;

export interface ForkInstanceSessionRoot {
  readonly provider: AgentSessionSource;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  /** Claude: <config>/projects. Codex: <home>/sessions. Pi: the sessions folder. */
  readonly sessionsDir: string;
  /** Claude: the config folder. Codex: the shared home. Pi: the sessions folder. */
  readonly homePath: string;
}

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);

interface InstanceEntry {
  readonly instanceId: ProviderInstanceId;
  readonly config: ProviderInstanceConfig;
}

/** The driver default instance first, then by instance id. */
export const forkCompareInstanceIds =
  (provider: string) =>
  (left: string, right: string): number =>
    Number(left !== provider) - Number(right !== provider) || left.localeCompare(right);

const enabledInstances = (
  provider: AgentSessionSource,
  providerInstances: Readonly<Record<string, ProviderInstanceConfig>>,
): ReadonlyArray<InstanceEntry> =>
  [
    ...Object.entries(providerInstances)
      .filter(([, config]) => config.driver === provider && resolveProviderInstanceEnabled(config))
      .map(([instanceId, config]) => ({ instanceId: ProviderInstanceId.make(instanceId), config })),
    ...(Object.hasOwn(providerInstances, provider)
      ? []
      : [
          {
            instanceId: ProviderInstanceId.make(provider),
            config: { driver: ProviderDriverKind.make(provider) },
          },
        ].filter((entry) => resolveProviderInstanceEnabled(entry.config))),
  ].toSorted((left, right) => forkCompareInstanceIds(provider)(left.instanceId, right.instanceId));

const instanceHome = Effect.fn("fork.sessionImport.instanceHome")(function* (
  provider: AgentSessionSource,
  { config }: InstanceEntry,
) {
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const environmentValue = (name: "CLAUDE_CONFIG_DIR" | "CODEX_HOME"): string | undefined =>
    ((configured) => (typeof configured === "string" ? configured : hostEnvironment[name]))(
      config.environment?.findLast((variable) => variable.name === name)?.value,
    );
  const absolute = (value: string) => path.resolve(expandHomePath(value, homeDir));

  if (provider === "pi") {
    const environment = yield* mergeProviderInstanceEnvironment(
      config.environment,
      hostEnvironment,
    );
    const sessionsDir = yield* resolvePiSessionsDir(
      environment,
      piHome(environment, homeDir, platform),
    );
    return Option.some({ sessionsDir, homePath: sessionsDir });
  }
  if (provider === "claudeAgent") {
    return Option.map(decodeClaudeSettings(config.config ?? {}), (settings) => {
      const configured = [settings.homePath, environmentValue("CLAUDE_CONFIG_DIR") ?? ""]
        .map((value) => value.trim())
        .find((value) => value.length > 0);
      const homePath =
        configured === undefined ? path.join(homeDir, ".claude") : absolute(configured);
      return { sessionsDir: path.join(homePath, "projects"), homePath };
    });
  }
  const settings = decodeCodexSettings(config.config ?? {});
  if (Option.isNone(settings)) return Option.none();
  const codexHome = environmentValue("CODEX_HOME")?.trim();
  const layout = yield* resolveCodexHomeLayout(
    settings.value.homePath.trim().length === 0 &&
      settings.value.shadowHomePath.trim().length === 0 &&
      codexHome
      ? { ...settings.value, homePath: codexHome }
      : settings.value,
  );
  return Option.some({
    sessionsDir: path.join(layout.sharedHomePath, "sessions"),
    homePath: layout.sharedHomePath,
  });
});

/** Session folders of each enabled instance. Two instances that share a folder both stay. */
export const forkInstanceSessionRoots = Effect.fn("fork.sessionImport.instanceSessionRoots")(
  function* () {
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new ForkSessionImportError({ message: `The settings cannot be read: ${cause.message}` }),
      ),
    );
    const roots = yield* Effect.forEach(FORK_SESSION_PROVIDERS, (provider) =>
      Effect.forEach(enabledInstances(provider, settings.providerInstances), (entry) =>
        instanceHome(provider, entry).pipe(
          Effect.map(
            Option.map((home): ForkInstanceSessionRoot => ({
              provider,
              instanceId: entry.instanceId,
              displayName: entry.config.displayName ?? entry.instanceId,
              ...home,
            })),
          ),
        ),
      ),
    );
    return roots.flat().flatMap(Option.toArray);
  },
);
