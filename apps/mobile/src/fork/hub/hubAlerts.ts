import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { FORK_HUB_WS_METHODS, type ForkHubPushRegisterInput } from "@t3tools/contracts/forkHub";
import { requireOptionalNativeModule } from "expo";
import * as Application from "expo-application";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
  clearAndroidAgentNotifications,
  configureAndroidAgentNotifications,
} from "../../features/agent-awareness/androidNotifications";
import {
  type NotificationPermissionResult,
  requestAgentNotificationPermission,
} from "../../features/agent-awareness/notificationPermissions";
import { subscribeAppActive } from "../../lib/appState";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import { runtime } from "../../lib/runtime";
import { uuidv4 } from "../../lib/uuid";
import { MobileStorage } from "../../persistence/mobile-storage";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { createHubAlerts, type HubAlertsState } from "./createHubAlerts";
import { onHubSignOut } from "./hubAccount";
import { hubPcsAtom } from "./hubPcs";
import { hubSessionAtom } from "./hubSession";

const ENABLED_KEY = "t3fork.hub.alerts";
const USER_KEY = "t3fork.hub.user-id";
const CALL_LIMIT = 20_000;

interface NativeHubAlerts {
  update(environmentIds: ReadonlyArray<string>): Promise<{
    readonly publicKey: string;
    readonly authSecrets: Readonly<Record<string, string>>;
  }>;
  clear(): Promise<void>;
}
type Keys = Awaited<ReturnType<NativeHubAlerts["update"]>>;

const native = requireOptionalNativeModule<NativeHubAlerts>("T3ForkHubAlerts");

const register = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:hub:push-register",
  tag: FORK_HUB_WS_METHODS.pushRegister,
});
const unregister = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:hub:push-unregister",
  tag: FORK_HUB_WS_METHODS.pushUnregister,
});

export const hubAlertsStateAtom = Atom.make<HubAlertsState | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:hub-alerts"),
);

/** The permission of Android. The user can change it outside the app. */
export const alertPermissionAtom = makePermissionStatusAtom<"checking" | "granted" | "denied">({
  label: "fork:hub-alert-permission",
  initial: "checking",
  read: () =>
    Notifications.getPermissionsAsync().then(
      ({ granted }) => (granted ? "granted" : "denied"),
      () => "denied",
    ),
});

/** The settings that the PCs get, or null while they load. */
const preferencesAtom = Atom.make((get) => {
  const result = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result) && !result.waiting
    ? {
        liveActivitiesEnabled: result.value.liveActivitiesEnabled !== false,
        notificationsEnabled: true,
        ...resolveThreadAlertKinds(result.value.notificationsOnlyWhenNeeded === true),
      }
    : null;
});

const held: { token: string | null; keys: Keys | null; userId: Promise<string> | null } = {
  token: null,
  keys: null,
  userId: null,
};

/** A random id that only this phone and its PCs know. It is not the Google account. */
const userId = () => {
  held.userId ??= (async () => {
    const saved = await SecureStore.getItemAsync(USER_KEY);
    if (saved) return saved;
    const id = uuidv4();
    await SecureStore.setItemAsync(USER_KEY, id);
    return id;
  })();
  held.userId.catch(() => {
    held.userId = null;
  });
  return held.userId;
};

const deviceId = () =>
  runtime.runPromise(
    Effect.flatMap(MobileStorage, (storage) => storage.loadOrCreateAgentAwarenessDeviceId),
  );

/** Gives a call to one PC a time limit. The error has no detail, because the input holds secrets. */
async function call<W, A, E>(command: AtomCommand<W, A, E>, input: W) {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), CALL_LIMIT);
  const result = await runAtomCommand(appAtomRegistry, command, input, {
    reportFailure: false,
    reportDefect: false,
    signal: limit.signal,
  });
  clearTimeout(timer);
  if (result._tag === "Failure") throw new Error("The PC did not take the call.");
}

const readToken = async () => {
  // Expo reports each read as a new address, so one read is enough.
  held.token ??= String((await Notifications.getDevicePushTokenAsync()).data);
  return held.token;
};

async function registrations(ids: ReadonlyArray<EnvironmentId>) {
  const [device, user, token] = await Promise.all([deviceId(), userId(), readToken()]);
  const preferences = appAtomRegistry.get(preferencesAtom);
  const { keys } = held;
  if (!keys || !preferences || !Application.applicationId) throw new Error("Not ready.");
  // The native code shows only messages for these two ids.
  configureAndroidAgentNotifications(device, user, preferences.liveActivitiesEnabled);
  const shared = {
    deviceId: device,
    userId: user,
    package: Application.applicationId,
    publicKey: keys.publicKey,
    ...(Application.nativeApplicationVersion
      ? { appVersion: Application.nativeApplicationVersion }
      : {}),
    preferences,
  };
  return new Map(
    ids.map((id) => {
      const authSecret = keys.authSecrets[id]!;
      return [
        id,
        {
          signature: JSON.stringify([shared, token, authSecret]),
          registration: {
            ...shared,
            token: Redacted.make(token),
            authSecret: Redacted.make(authSecret),
          } satisfies ForkHubPushRegisterInput,
        },
      ];
    }),
  );
}

const alerts = createHubAlerts<ForkHubPushRegisterInput>({
  pcs: () => (appAtomRegistry.get(preferencesAtom) ? appAtomRegistry.get(hubPcsAtom) : null),
  loadEnabled: async () => (await SecureStore.getItemAsync(ENABLED_KEY)) === "on",
  saveEnabled: (enabled) => SecureStore.setItemAsync(ENABLED_KEY, enabled ? "on" : "off"),
  prepareKeys: async (ids) => {
    held.keys = null;
    held.keys = (await native?.update(ids)) ?? null;
  },
  registrations,
  clear: async () => {
    clearAndroidAgentNotifications();
    await native?.clear();
    const { token } = held;
    held.token = null;
    // A PC that is away then learns from Firebase that this address ended.
    if (token) void Notifications.unregisterForNotificationsAsync().catch(() => {});
  },
  register: (environmentId, input) => call(register, { environmentId, input }),
  unregister: (environmentId) => call(unregister, { environmentId, input: {} }),
  onState: (state) => appAtomRegistry.set(hubAlertsStateAtom, state),
  now: Date.now,
  later: (milliseconds, task) => {
    const timer = setTimeout(task, milliseconds);
    return () => clearTimeout(timer);
  },
});

/** Turns the alerts on or off. Android asks the user for the permission only here. */
export async function setHubAlerts(enabled: boolean): Promise<NotificationPermissionResult> {
  if (!enabled) {
    await alerts.setEnabled(false);
    return { type: "granted" };
  }
  const permission = await runtime.runPromise(requestAgentNotificationPermission);
  if (permission.type === "granted") await alerts.setEnabled(true);
  return permission;
}

/** Keeps the alerts of each saved PC up to date while the app runs. */
export function installHubAlerts(): () => void {
  if (!native) return () => {};
  const sync = () => void alerts.sync();
  const stops = [
    appAtomRegistry.subscribe(hubPcsAtom, sync, { immediate: true }),
    appAtomRegistry.subscribe(preferencesAtom, sync),
    appAtomRegistry.subscribe(hubSessionAtom, (state) => {
      if (state === "signed-in") void alerts.signIn();
    }),
    subscribeAppActive(() => void alerts.resume()),
    onHubSignOut(alerts.signOut),
    alerts.dispose,
  ];
  const tokens = Notifications.addPushTokenListener(({ data }) => {
    // Before the first read, nobody asked for alerts.
    if (held.token === null || held.token === data) return;
    held.token = String(data);
    sync();
  });
  return () => {
    stops.forEach((stop) => stop());
    tokens.remove();
  };
}
