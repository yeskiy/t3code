import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkAgentDetail,
  ForkAgentDraft,
  ForkTurnAgent,
} from "@t3tools/contracts/forkDelegationAgent";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  DEFAULT_CLAUDE_SYNCED_SKILLS_INSTANCE,
  resolveSyncedSkillsForClaudeInstance,
} from "../syncedSkills/ClaudeSyncedSkills.ts";
import {
  ForkAgentError,
  parseAgentFile,
  renderAgentFile,
  type ForkAgentDefinition,
} from "./agentFile.ts";
import { readSkillText, skillRoots } from "./skillText.ts";

export const FORK_AGENT_TEXT_MAX_BYTES = 32 * 1024;
const STORE_MAX_ENTRIES = 5000;
const LIMIT_TEXT = {
  "read-only": "read-only: do not create, edit, or delete files.",
  "no-delegation": "no-delegation: do not delegate, do the work yourself.",
} as const;

const StoreEntry = Schema.Struct({
  agent: Schema.String,
  at: Schema.String,
});
type StoreEntry = typeof StoreEntry.Type;

const StoreFile = Schema.Struct({
  version: Schema.optional(Schema.Number),
  threads: Schema.optional(Schema.Record(Schema.String, StoreEntry)),
});

const decodeStoreFile = Schema.decodeUnknownEffect(Schema.fromJsonString(StoreFile));
const encodeStoreFile = Schema.encodeEffect(Schema.fromJsonString(StoreFile));

export class ForkDelegationAgents extends Context.Service<
  ForkDelegationAgents,
  {
    readonly list: Effect.Effect<ReadonlyArray<ForkAgentDefinition>, ForkAgentError>;
    readonly resolveForTask: (input: {
      readonly agent?: string | undefined;
      readonly role?: string | undefined;
    }) => Effect.Effect<ForkAgentDefinition | undefined, ForkAgentError>;
    readonly record: (childThreadId: ThreadId, agentName: string) => Effect.Effect<void>;
    readonly forThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ForkTurnAgent | undefined, ForkAgentError>;
    readonly describe: (input: {
      readonly includeInstructions: boolean;
      readonly name?: string | undefined;
      readonly threadId?: ThreadId | undefined;
    }) => Effect.Effect<ReadonlyArray<ForkAgentDetail>, ForkAgentError>;
    readonly save: (input: {
      readonly previousName?: string | undefined;
      readonly agent: ForkAgentDraft;
    }) => Effect.Effect<ForkAgentDetail, ForkAgentError>;
    readonly remove: (name: string) => Effect.Effect<void, ForkAgentError>;
  }
>()("t3/fork/delegationAgents/ForkDelegationAgents") {}

export const make = Effect.fn("fork.ForkDelegationAgents.make")(function* (input: {
  readonly agentsDir: string;
  readonly storePath: string;
  readonly skillRoots: ReadonlyArray<string>;
  readonly extraSkillRoots?: Effect.Effect<ReadonlyArray<string>>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const writeLock = yield* Semaphore.make(1);
  const stored = yield* fs.readFileString(input.storePath).pipe(
    Effect.flatMap(decodeStoreFile),
    Effect.map((parsed): Record<string, StoreEntry> => ({ ...parsed.threads })),
    Effect.orElseSucceed((): Record<string, StoreEntry> => ({})),
  );
  const store = yield* Ref.make(stored);

  const fileOf = (name: string) => path.join(input.agentsDir, `${name}.md`);

  /** Every agent file, parsed or failed, sorted by file name. */
  const readEntries = Effect.gen(function* () {
    const names = yield* fs
      .readDirectory(input.agentsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    return yield* Effect.forEach(
      names.filter((name) => name.endsWith(".md")).toSorted(),
      (name) => {
        const file = path.join(input.agentsDir, name);
        return fs.readFileString(file).pipe(
          Effect.mapError(
            (cause) => new ForkAgentError({ detail: `Agent file ${file} cannot be read.`, cause }),
          ),
          Effect.flatMap((text) => parseAgentFile({ path: file, text })),
          Effect.result,
          Effect.map((result) => ({ fileName: name.slice(0, -3), result })),
        );
      },
    );
  }).pipe(Effect.provide(services));

  const duplicateRole = (agents: ReadonlyArray<ForkAgentDefinition>) => {
    const owners = agents.flatMap((agent) =>
      agent.roles.map((role) => [role, agent.name] as const),
    );
    const duplicate = owners.find(
      ([role], index) => owners.findIndex(([other]) => other === role) !== index,
    );
    return duplicate === undefined
      ? undefined
      : new ForkAgentError({
          detail: `Role ${duplicate[0]} is in more than one agent: ${owners
            .filter(([role]) => role === duplicate[0])
            .map(([, name]) => name)
            .join(", ")}.`,
        });
  };

  const list = Effect.gen(function* () {
    const entries = yield* readEntries;
    const agents = yield* Effect.forEach(entries, (entry) => Effect.fromResult(entry.result));
    const duplicate = duplicateRole(agents);
    return duplicate === undefined ? agents : yield* duplicate;
  });

  const resolveRoots = input.extraSkillRoots
    ? input.extraSkillRoots.pipe(
        Effect.map((extra) => [...input.skillRoots, ...extra]),
        Effect.orElseSucceed(() => input.skillRoots),
      )
    : Effect.succeed(input.skillRoots);

  const instructionsOf = (agent: ForkAgentDefinition) =>
    (agent.skills.length === 0 ? Effect.succeed(input.skillRoots) : resolveRoots).pipe(
      Effect.flatMap((roots) =>
        Effect.forEach(agent.skills, (name) =>
          readSkillText({ name, roots }).pipe(
            Effect.map((text) => `### Skill: ${name}\n\n${text}`),
          ),
        ),
      ),
      Effect.map((skills) =>
        [
          `## T3 agent: ${agent.name}`,
          ...(agent.body === "" ? [] : [agent.body]),
          ...(agent.limits.length === 0
            ? []
            : [`Limits: ${agent.limits.map((limit) => LIMIT_TEXT[limit]).join(" ")}`]),
          ...skills,
        ].join("\n\n"),
      ),
      Effect.filterOrFail(
        (text) => Buffer.byteLength(text) <= FORK_AGENT_TEXT_MAX_BYTES,
        (text) =>
          new ForkAgentError({
            detail: `Agent ${agent.name} is ${Buffer.byteLength(text)} bytes. The cap is ${FORK_AGENT_TEXT_MAX_BYTES} bytes.`,
          }),
      ),
      Effect.provide(services),
    );

  const resolveForTask = Effect.fn("ForkDelegationAgents.resolveForTask")(function* (request: {
    readonly agent?: string | undefined;
    readonly role?: string | undefined;
  }) {
    const agents = yield* list;
    const agent =
      request.agent !== undefined
        ? agents.find((candidate) => candidate.name === request.agent)
        : agents.find(
            (candidate) => request.role !== undefined && candidate.roles.includes(request.role),
          );
    if (request.agent !== undefined && agent === undefined) {
      return yield* new ForkAgentError({
        detail: `Unknown agent ${request.agent}. Agents: ${agents.map((a) => a.name).join(", ")}.`,
      });
    }
    if (agent !== undefined) yield* instructionsOf(agent);
    return agent;
  });

  const record = Effect.fn("ForkDelegationAgents.record")(
    function* (childThreadId: ThreadId, agentName: string) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const next = Object.fromEntries(
        Object.entries({
          ...(yield* Ref.get(store)),
          [childThreadId]: { agent: agentName, at: now },
        })
          .toSorted(([, a], [, b]) => b.at.localeCompare(a.at))
          .slice(0, STORE_MAX_ENTRIES),
      );
      yield* Ref.set(store, next);
      yield* fs.makeDirectory(path.dirname(input.storePath), { recursive: true });
      const contents = yield* encodeStoreFile({ version: 1, threads: next });
      yield* writeFileStringAtomically({ filePath: input.storePath, contents });
    },
    (effect) =>
      writeLock
        .withPermits(1)(effect)
        .pipe(
          Effect.provide(services),
          Effect.catch((cause) => Effect.logWarning("fork agent store write failed", { cause })),
        ),
  );

  const forThread = Effect.fn("ForkDelegationAgents.forThread")(function* (threadId: ThreadId) {
    const entry = (yield* Ref.get(store))[threadId];
    if (entry === undefined) return undefined;
    const agent = (yield* list).find((candidate) => candidate.name === entry.agent);
    if (agent === undefined) {
      return yield* new ForkAgentError({ detail: `Agent ${entry.agent} is no longer defined.` });
    }
    return {
      name: agent.name,
      limits: agent.limits,
      instructions: yield* instructionsOf(agent),
    } satisfies ForkTurnAgent;
  });

  const detailOf = (agent: ForkAgentDefinition, includeInstructions: boolean) =>
    instructionsOf(agent).pipe(
      Effect.map((text) => ({
        instructionsBytes: Buffer.byteLength(text),
        ...(includeInstructions ? { instructions: text } : {}),
      })),
      Effect.catch((error) => Effect.succeed({ problem: error.message })),
      Effect.map((rendered): ForkAgentDetail => ({
        name: agent.name,
        description: agent.description,
        ...(agent.provider === undefined ? {} : { provider: agent.provider }),
        roles: [...agent.roles],
        limits: [...agent.limits],
        skills: [...agent.skills],
        defaults: Object.entries(agent.defaults).map(([driver, preset]) => ({
          driver,
          ...(preset.model === undefined ? {} : { model: preset.model }),
          ...(preset.effort === undefined ? {} : { effort: preset.effort }),
        })),
        ...rendered,
      })),
    );

  const describe = Effect.fn("ForkDelegationAgents.describe")(function* (request: {
    readonly includeInstructions: boolean;
    readonly name?: string | undefined;
    readonly threadId?: ThreadId | undefined;
  }) {
    const wanted =
      request.threadId === undefined
        ? request.name
        : (yield* Ref.get(store))[request.threadId]?.agent;
    if (request.threadId !== undefined && wanted === undefined) return [];
    const entries = yield* readEntries;
    const parsed = entries.flatMap((entry) =>
      entry.result._tag === "Success" ? [entry.result.success] : [],
    );
    const shown = entries.filter(
      (entry) =>
        wanted === undefined ||
        (entry.result._tag === "Success" ? entry.result.success.name : entry.fileName) === wanted,
    );
    if (wanted !== undefined && shown.length === 0) {
      return [
        {
          name: wanted,
          description: "",
          roles: [],
          limits: [],
          skills: [],
          defaults: [],
          problem: `Agent ${wanted} is no longer defined.`,
        },
      ] satisfies ReadonlyArray<ForkAgentDetail>;
    }
    return yield* Effect.forEach(shown, (entry) => {
      if (entry.result._tag === "Failure") {
        return Effect.succeed({
          name: entry.fileName,
          description: "",
          roles: [],
          limits: [],
          skills: [],
          defaults: [],
          problem: entry.result.failure.message,
          broken: true,
        } satisfies ForkAgentDetail);
      }
      const agent = entry.result.success;
      const duplicate = duplicateRole(
        parsed.filter(
          (other) => other === agent || other.roles.some((role) => agent.roles.includes(role)),
        ),
      );
      return detailOf(agent, request.includeInstructions).pipe(
        Effect.map((detail): ForkAgentDetail => ({
          ...detail,
          ...(request.includeInstructions ? { body: agent.body } : {}),
          ...(duplicate === undefined || detail.problem !== undefined
            ? {}
            : { problem: duplicate.message }),
        })),
      );
    });
  });

  /** Refuses an agent file that is a link, so a write never leaves the agents folder. */
  const assertPlainFile = Effect.fn("ForkDelegationAgents.assertPlainFile")(function* (
    file: string,
  ) {
    const isLink = yield* fs.readLink(file).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (isLink) {
      return yield* new ForkAgentError({
        detail: `Agent file ${file} is a link. Edit the file it points to by hand.`,
      });
    }
    const exists = yield* fs
      .exists(file)
      .pipe(
        Effect.mapError(
          (cause) => new ForkAgentError({ detail: `Agent file ${file} cannot be read.`, cause }),
        ),
      );
    return exists ? ("file" as const) : ("missing" as const);
  });

  const save = Effect.fn("ForkDelegationAgents.save")(
    function* (request: {
      readonly previousName?: string | undefined;
      readonly agent: ForkAgentDraft;
    }) {
      const target = fileOf(request.agent.name);
      const previous =
        request.previousName === undefined ? undefined : fileOf(request.previousName);
      const renamed = previous !== undefined && previous !== target;
      const targetKind = yield* assertPlainFile(target);
      const previousKind = previous === undefined ? undefined : yield* assertPlainFile(previous);
      if (previous !== undefined && previousKind === "missing") {
        return yield* new ForkAgentError({
          detail: `Agent ${request.previousName} is no longer defined.`,
        });
      }
      if ((previous === undefined || renamed) && targetKind !== "missing") {
        return yield* new ForkAgentError({ detail: `Agent ${request.agent.name} already exists.` });
      }
      const previousText =
        previous === undefined
          ? undefined
          : yield* fs.readFileString(previous).pipe(Effect.orElseSucceed(() => undefined));
      const text = renderAgentFile(request.agent, previousText);
      const agent = yield* parseAgentFile({ path: target, text });
      const others = (yield* readEntries).flatMap((entry) =>
        entry.result._tag === "Success" &&
        entry.result.success.name !== request.previousName &&
        entry.result.success.name !== agent.name
          ? [entry.result.success]
          : [],
      );
      const duplicate = duplicateRole([...others, agent]);
      if (duplicate !== undefined) return yield* duplicate;
      yield* instructionsOf(agent);
      yield* fs
        .makeDirectory(input.agentsDir, { recursive: true })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ForkAgentError({ detail: `Folder ${input.agentsDir} cannot be created.`, cause }),
          ),
        );
      yield* writeFileStringAtomically({ filePath: target, contents: text }).pipe(
        Effect.mapError(
          (cause) =>
            new ForkAgentError({ detail: `Agent file ${target} cannot be written.`, cause }),
        ),
      );
      if (renamed) {
        yield* fs
          .remove(previous)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ForkAgentError({ detail: `Agent file ${previous} cannot be removed.`, cause }),
            ),
          );
      }
      return yield* detailOf(agent, true).pipe(
        Effect.map((detail) => ({ ...detail, body: agent.body })),
      );
    },
    (effect) => writeLock.withPermits(1)(effect).pipe(Effect.provide(services)),
  );

  const remove = Effect.fn("ForkDelegationAgents.remove")(
    function* (name: string) {
      const file = fileOf(name);
      if ((yield* assertPlainFile(file)) === "missing") {
        return yield* new ForkAgentError({ detail: `Agent ${name} is no longer defined.` });
      }
      yield* fs
        .remove(file)
        .pipe(
          Effect.mapError(
            (cause) =>
              new ForkAgentError({ detail: `Agent file ${file} cannot be removed.`, cause }),
          ),
        );
    },
    (effect) => writeLock.withPermits(1)(effect).pipe(Effect.provide(services)),
  );

  return ForkDelegationAgents.of({
    list,
    resolveForTask,
    record,
    forThread,
    describe,
    save,
    remove,
  });
});

export const layer = Layer.effect(
  ForkDelegationAgents,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const hostEnvironment = yield* HostProcess.Environment;
    const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
    const emptySettings: Pick<ServerSettings, "providerInstances"> = { providerInstances: {} };
    const extraSkillRoots = (
      Option.isSome(serverSettings)
        ? serverSettings.value.getSettings.pipe(Effect.orElseSucceed(() => emptySettings))
        : Effect.succeed(emptySettings)
    ).pipe(
      Effect.flatMap((settings) =>
        resolveSyncedSkillsForClaudeInstance({
          claudeInstanceId: DEFAULT_CLAUDE_SYNCED_SKILLS_INSTANCE,
          settings,
          hostEnvironment,
        }),
      ),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Platform, platform),
    );
    return yield* make({
      agentsDir: path.join(config.stateDir, "agents"),
      storePath: path.join(config.stateDir, "fork", "delegation-agents.json"),
      skillRoots: skillRoots(path, home),
      extraSkillRoots,
    });
  }),
);
