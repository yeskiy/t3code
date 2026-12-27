import { afterEach, expect, it, vi } from "vite-plus/test";

import { applyForkIdentity } from "./identity";
import withForkManifest from "./withForkManifest.cjs";

const T3_VALUES = {
  T3CODE_RELAY_URL: "https://relay.t3.codes",
  EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk",
  EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID: "google-client",
  EXPO_PUBLIC_OTLP_TRACES_TOKEN: "traces-token",
};
const FORK = { T3CODE_FORK_MOBILE: "1", T3CODE_FORK_HUB_URL: "https://hub.example.org" };

afterEach(() => vi.unstubAllEnvs());

async function loadConfig(env: Record<string, string | undefined>) {
  vi.resetModules();
  const unset = { APP_VARIANT: undefined, T3CODE_FORK_MOBILE: undefined };
  Object.entries({ ...unset, ...T3_VALUES, ...env }).forEach(([name, value]) =>
    vi.stubEnv(name, value),
  );
  return (await import("../app.config.ts")).default;
}

it("returns the upstream config when the fork build is off", async () => {
  const upstream = await loadConfig({});
  expect(upstream).toMatchObject({ name: "T3 Code", android: { package: "com.t3tools.t3code" } });
  expect(applyForkIdentity(upstream, {})).toBe(upstream);
});

it("leaves no T3 identifier, update server, account, or telemetry address on Android", async () => {
  const config = await loadConfig(FORK);
  const { ios: _ios, plugins: _plugins, ...android } = config;
  expect(JSON.stringify(android)).not.toMatch(
    /t3\.codes|com\.t3tools|d763fcb8|u\.expo\.dev|axiom|pingdotgg|"t3code|"pk"|google-client|traces-token/,
  );
  expect(config).toMatchObject({
    name: "T3 Mobile",
    scheme: "t3fork",
    updates: { enabled: false },
    android: {
      package: "com.yeskiy.t3fork",
      allowBackup: false,
      intentFilters: [],
      versionCode: 1,
    },
    extra: { forkHub: { url: "https://hub.example.org", scheme: "t3fork" } },
  });
});

it.each([
  undefined,
  "http://hub.example.org",
  "http://127.0.0.1:8788",
  "https://u:p@hub.example.org",
  "https://hub.example.org/x",
])("refuses the hub address %j in a release", async (url) => {
  const upstream = await loadConfig({});
  expect(() => applyForkIdentity(upstream, { ...FORK, T3CODE_FORK_HUB_URL: url })).toThrow(
    "T3CODE_FORK_HUB_URL",
  );
});

it("accepts a hub on this computer only in the development variant", async () => {
  const config = await loadConfig({
    ...FORK,
    APP_VARIANT: "development",
    T3CODE_FORK_HUB_URL: "http://127.0.0.1:8788",
  });
  expect(config).toMatchObject({
    scheme: "t3fork-dev",
    android: { package: "com.yeskiy.t3fork.dev" },
    extra: { forkHub: { url: "http://127.0.0.1:8788" } },
  });
});

it("lets no clear message past the native alert code", async () => {
  const config = await loadConfig(FORK);
  expect(config.plugins).toContain("./fork/withForkManifest.cjs");
  expect((await loadConfig({})).plugins).not.toContain("./fork/withForkManifest.cjs");
  const plugged = withForkManifest({ name: "x", slug: "x" }) as unknown as {
    mods: {
      android: { manifest: (config: object) => Promise<{ modResults: typeof modResults }> };
    };
  };
  const application: Record<string, unknown> = { $: { "android:name": ".MainApplication" } };
  const modResults = { manifest: { application: [application] } };
  await plugged.mods.android.manifest({ modRequest: {}, modResults });
  expect(application["meta-data"]).toEqual([
    { $: { "android:name": "t3.fork.hub", "android:value": "true" } },
    {
      $: {
        "android:name": "firebase_messaging_notification_delegation_enabled",
        "android:value": "false",
      },
    },
  ]);
});
