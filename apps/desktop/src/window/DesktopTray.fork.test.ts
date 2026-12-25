/* oxlint-disable t3code/no-mock-soup-in-tests -- electron has no tray outside a real desktop. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({
  Tray: class {
    setToolTip() {}
    setContextMenu() {}
    on() {}
    destroy() {}
  },
  Menu: { buildFromTemplate: (template: unknown) => template },
}));

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopTray from "./DesktopTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

/** Starts the tray service on a settings file and reads whether closing hides the window. */
const closesToTray = (settingsPath: string) =>
  Effect.gen(function* () {
    yield* (yield* DesktopTray.DesktopTray).initialize;
    return yield* Ref.get((yield* DesktopState.DesktopState).closeToTray);
  }).pipe(
    Effect.provide(
      DesktopTray.layer.pipe(
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(DesktopClientSettings.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              platform: "win32",
              displayName: "T3 Code",
              clientSettingsPath: settingsPath,
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
            Layer.succeed(DesktopAssets.DesktopAssets, {
              iconPaths: Effect.succeed({
                ico: Option.some("icon.ico"),
                icns: Option.none(),
                png: Option.none(),
              }),
              resolveResourcePath: () => Effect.succeedNone,
            }),
            Layer.mock(DesktopWindow.DesktopWindow)({}),
            Layer.mock(ElectronApp.ElectronApp)({}),
            Layer.mock(ElectronWindow.ElectronWindow)({}),
          ),
        ),
      ),
    ),
    Effect.scoped,
  );

describe("fork tray default", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect.each([
      { name: "no settings file", stored: undefined, expected: true },
      { name: "a file without the key", stored: '{"settings":{"wordWrap":true}}', expected: true },
      { name: "a legacy flat file without the key", stored: '{"wordWrap":true}', expected: true },
      { name: "a file that does not parse", stored: "{not json", expected: true },
      {
        name: "a file with the key off",
        stored: '{"settings":{"keepRunningInTray":false}}',
        expected: false,
      },
    ])("closes to the tray with $name: $expected", ({ stored, expected }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-tray-" });
        const settingsPath = (yield* Path.Path).join(directory, "client-settings.json");
        if (stored !== undefined) yield* fs.writeFileString(settingsPath, stored);
        assert.equal(yield* closesToTray(settingsPath), expected);
      }),
    );

    it.effect("keeps the tray off after the user switches it off and restarts", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-tray-" });
        const settingsPath = (yield* Path.Path).join(directory, "client-settings.json");
        yield* Effect.gen(function* () {
          yield* (yield* DesktopClientSettings.DesktopClientSettings).set({
            ...DEFAULT_CLIENT_SETTINGS,
            keepRunningInTray: false,
          });
        }).pipe(
          Effect.provide(
            DesktopClientSettings.layer.pipe(
              Layer.provide(
                Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
                  clientSettingsPath: settingsPath,
                } as DesktopEnvironment.DesktopEnvironment["Service"]),
              ),
            ),
          ),
        );
        assert.isFalse(yield* closesToTray(settingsPath));
      }),
    );
  });
});
