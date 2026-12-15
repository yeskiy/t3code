// oxlint-disable effecttsgo/node-builtin-import -- fixtures need junctions and set modification times.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings as ContractServerSettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../../serverSettings.ts";

type ProviderInstances = ContractServerSettings["providerInstances"];

export const makeTempDir = Effect.fn("sessionImport.testkit.makeTempDir")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fork-session-import-" }),
  );
});

/** Writes a file and its folders. An epoch in milliseconds sets the modification time. */
export const writeFixture = (filePath: string, contents: string, modifiedAtMs?: number): string => {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents);
  if (modifiedAtMs !== undefined) {
    NodeFS.utimesSync(filePath, modifiedAtMs / 1000, modifiedAtMs / 1000);
  }
  return filePath;
};

export const linkFolder = (target: string, link: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(link), { recursive: true });
  NodeFS.symlinkSync(target, link, "junction");
};

export const jsonl = (records: ReadonlyArray<unknown>): string =>
  records.map((record) => `${JSON.stringify(record)}\n`).join("");

export const instanceId = (value: string) => ProviderInstanceId.make(value);

export const claudeInstance = (homePath: string, extra: Record<string, unknown> = {}) => ({
  driver: ProviderDriverKind.make("claudeAgent"),
  config: { homePath },
  ...extra,
});

export const codexInstance = (homePath: string) => ({
  driver: ProviderDriverKind.make("codex"),
  config: { homePath },
});

export const piInstance = (sessionsDir: string) => ({
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  environment: [{ name: "PI_CODING_AGENT_SESSION_DIR", value: sessionsDir, sensitive: false }],
  config: {},
});

const disabled = (driver: string) => ({ driver: ProviderDriverKind.make(driver), enabled: false });

/** Settings with the given instances. Default instances stay off the real home. */
export const layerFixtureSettings = (home: string, providerInstances: ProviderInstances) =>
  Layer.mergeAll(
    ServerSettings.layerTest({
      providerInstances: {
        [instanceId("claudeAgent")]: disabled("claudeAgent"),
        [instanceId("codex")]: disabled("codex"),
        [instanceId("pi")]: disabled("pi"),
        ...providerInstances,
      },
    }),
    Layer.succeed(HostProcess.HomeDirectory, home),
    Layer.succeed(HostProcess.Environment, {}),
  );
