import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { forkInstanceSessionRoots } from "./instanceHomes.ts";
import {
  claudeInstance,
  instanceId,
  layerFixtureSettings,
  linkFolder,
  makeTempDir,
  piInstance,
} from "./sessionImport.testkit.ts";

const roots = (home: string, providerInstances: Parameters<typeof layerFixtureSettings>[1]) =>
  forkInstanceSessionRoots().pipe(Effect.provide(layerFixtureSettings(home, providerInstances)));

it.layer(NodeServices.layer)("forkInstanceSessionRoots", (it) => {
  it.effect("keeps two Claude instances whose projects folders link to one folder", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      linkFolder(path.join(tmp, "shared"), path.join(tmp, "claude", "projects"));
      linkFolder(path.join(tmp, "shared"), path.join(tmp, "claude-pag", "projects"));
      const result = yield* roots(tmp, {
        [instanceId("claudeWork")]: claudeInstance(path.join(tmp, "claude-pag"), {
          displayName: "Work",
        }),
        [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude")),
      });
      expect(result).toEqual([
        {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          displayName: "claudeAgent",
          sessionsDir: path.join(tmp, "claude", "projects"),
          homePath: path.join(tmp, "claude"),
        },
        {
          provider: "claudeAgent",
          instanceId: "claudeWork",
          displayName: "Work",
          sessionsDir: path.join(tmp, "claude-pag", "projects"),
          homePath: path.join(tmp, "claude-pag"),
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives no root for a disabled instance", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      expect(
        yield* roots(tmp, {
          [instanceId("claudeWork")]: claudeInstance(path.join(tmp, "claude-pag"), {
            enabled: false,
          }),
        }),
      ).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("uses CLAUDE_CONFIG_DIR of the instance environment when no home is set", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const result = yield* roots(tmp, {
        [instanceId("claudeWork")]: claudeInstance("", {
          environment: [
            { name: "CLAUDE_CONFIG_DIR", value: path.join(tmp, "from-env"), sensitive: false },
          ],
        }),
      });
      expect(result.map((root) => root.homePath)).toEqual([path.join(tmp, "from-env")]);
    }).pipe(Effect.scoped),
  );

  it.effect("uses the Pi session folder of the instance environment", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const result = yield* roots(tmp, { [instanceId("pi")]: piInstance(path.join(tmp, "pi")) });
      expect(result.map((root) => [root.provider, root.sessionsDir, root.homePath])).toEqual([
        ["pi", path.join(tmp, "pi"), path.join(tmp, "pi")],
      ]);
    }).pipe(Effect.scoped),
  );
});
