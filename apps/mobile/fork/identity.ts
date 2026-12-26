import type { ExpoConfig } from "expo/config";

// expo-observe stops the app without an id. This one belongs to no project.
const NO_PROJECT = "00000000-0000-0000-0000-000000000000";

const BACKGROUND = "#1F2A44";
const FOREGROUND = "./fork/assets/icon-foreground.png";

/** The icons that a plugin writes into the Android project. */
const PLUGIN_ICONS: Readonly<Record<string, object>> = {
  "expo-notifications": { icon: "./fork/assets/notification-icon.png", color: BACKGROUND },
  "expo-quick-actions": {
    androidIcons: {
      shortcut_icon: { foregroundImage: FOREGROUND, backgroundColor: BACKGROUND },
    },
  },
};

const forkPlugins = (plugins: ExpoConfig["plugins"] = []): ExpoConfig["plugins"] => [
  ...plugins.map((plugin): (typeof plugins)[number] => {
    const [name, options] = Array.isArray(plugin) ? plugin : [plugin];
    const icons = name ? PLUGIN_ICONS[name] : undefined;
    return name && icons ? [name, { ...options, ...icons }] : plugin;
  }),
  "./fork/withForkNotificationMark.cjs",
];

type Env = Readonly<Record<string, string | undefined>>;

function hubOrigin(value: string | undefined, development: boolean): string {
  const url = URL.canParse(value ?? "") ? new URL(value!) : null;
  const loopback = url?.hostname === "127.0.0.1" || url?.hostname === "localhost";
  const secure =
    url?.protocol === "https:" || (development && loopback && url?.protocol === "http:");
  if (
    !url ||
    !secure ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("T3CODE_FORK_HUB_URL must be an https origin without a path.");
  }
  return url.origin;
}

/** Gives the fork build its own identity and removes every T3 service. */
export function applyForkIdentity(config: ExpoConfig, env: Env): ExpoConfig {
  if (env.T3CODE_FORK_MOBILE !== "1") return config;
  const development = config.extra?.appVariant === "development";
  const scheme = (env.T3CODE_FORK_APP_SCHEME ?? "t3fork") + (development ? "-dev" : "");
  const name = (env.T3CODE_FORK_APP_NAME ?? "T3 Mobile") + (development ? " Dev" : "");
  const icon = env.T3CODE_FORK_APP_ICON ?? "./fork/assets/icon.png";
  const { owner: _owner, ...rest } = config;
  return {
    ...rest,
    name,
    slug: "t3-fork",
    scheme,
    icon,
    updates: { enabled: false },
    android: {
      ...config.android,
      icon,
      package: (env.T3CODE_FORK_APP_ID ?? "com.yeskiy.t3fork") + (development ? ".dev" : ""),
      versionCode: Number(env.T3CODE_FORK_VERSION_CODE ?? 1),
      allowBackup: false,
      intentFilters: [],
      adaptiveIcon: {
        foregroundImage: FOREGROUND,
        backgroundColor: BACKGROUND,
      },
    },
    web: { favicon: icon },
    plugins: forkPlugins(config.plugins),
    extra: {
      appVariant: config.extra?.appVariant,
      iosPersonalTeamBuild: false,
      relay: { url: null },
      clerk: { publishableKey: null, jwtTemplate: null },
      observability: { tracesUrl: null, tracesDataset: null, tracesToken: null },
      eas: { projectId: NO_PROJECT, observe: { endpointUrl: "https://observe.invalid" } },
      forkHub: { url: hubOrigin(env.T3CODE_FORK_HUB_URL, development), scheme, name },
    },
  };
}
