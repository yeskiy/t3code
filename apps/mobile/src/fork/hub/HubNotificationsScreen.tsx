/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { Linking } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../../features/settings/components/SettingsScreen";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { SettingsSwitchRow } from "../../features/settings/components/SettingsSwitchRow";
import { environmentCatalog } from "../../connection/catalog";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import type { PcAlertState } from "./createHubAlerts";
import { alertPermissionAtom, hubAlertsStateAtom, setHubAlerts } from "./hubAlerts";

const PC_TEXT: Record<PcAlertState, string> = {
  registered: "Alerts on",
  pending: "Waiting for a connection",
  failed: "Could not turn on alerts. The app tries again",
};

const askForAndroidSettings = () =>
  Dialog.alert("Alerts are off in Android settings", "Allow notifications for this app there", [
    { text: "Cancel", style: "cancel" },
    { text: "Open settings", onPress: () => void Linking.openSettings() },
  ]);

const changeAlerts = (enabled: boolean) =>
  setHubAlerts(enabled).then(
    (result) => {
      if (result.type === "denied" && !result.canAskAgain) askForAndroidSettings();
    },
    () => Dialog.alert("Could not change the alerts", "Try again"),
  );

function PcRow(props: { readonly id: EnvironmentId; readonly state: PcAlertState }) {
  const label = useAtomValue(
    environmentCatalog.catalogValueAtom,
    ({ entries }) => entries.get(props.id)?.target.label ?? "PC",
  );
  return <ListRowLayout icon="desktopcomputer" label={label} description={PC_TEXT[props.state]} />;
}

/** The alerts of a hub build. The PCs send them through the hub, not through T3 Connect. */
export function HubNotificationsScreen() {
  const insets = useSafeAreaInsets();
  const alerts = useAtomValue(hubAlertsStateAtom);
  const permission = useAtomValue(alertPermissionAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [busy, setBusy] = useState(false);
  const saved = AsyncResult.getOrElse(preferences, () => null);
  const blocked = alerts?.enabled === true && permission === "denied";
  const on = alerts?.enabled === true && permission !== "denied";

  const change = async (enabled: boolean) => {
    setBusy(true);
    await changeAlerts(enabled);
    setBusy(false);
  };

  return (
    <SettingsScreen title="Notifications">
      <ScreenScrollView
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection>
          <SettingsSwitchRow
            icon="bell.badge"
            label="Alerts"
            subtitle="Approvals, questions, and finished or failed work"
            disabled={busy || alerts === null || permission === "checking"}
            value={on}
            onValueChange={(value) => void change(value)}
          />
          <SettingsSwitchRow
            icon="person.badge.clock"
            label="Only when a thread needs you"
            subtitle="No alert when work finishes"
            disabled={!on || saved === null}
            value={saved?.notificationsOnlyWhenNeeded === true}
            onValueChange={(value) => void savePreferences({ notificationsOnlyWhenNeeded: value })}
          />
          <SettingsSwitchRow
            icon="bolt.circle"
            label="Progress card"
            subtitle="One card for the work on all PCs"
            disabled={!on || saved === null}
            value={saved?.liveActivitiesEnabled !== false}
            onValueChange={(value) => void savePreferences({ liveActivitiesEnabled: value })}
          />
          {blocked ? (
            <ListActionRow
              icon="exclamationmark.triangle"
              label="Alerts are off in Android settings"
              description="Open settings"
              onPress={() => void Linking.openSettings()}
            />
          ) : null}
        </SettingsSection>
        {on ? (
          <SettingsSection title="PCs">
            {alerts.noAddress ? (
              <ListRowLayout
                icon="wifi.slash"
                label="Google does not answer"
                description="Alerts need Google Play services and the internet. The app tries again"
              />
            ) : (
              [...alerts.pcs].map(([id, state]) => <PcRow key={id} id={id} state={state} />)
            )}
          </SettingsSection>
        ) : null}
        <SettingsSection title="Battery">
          <ListActionRow
            icon="gearshape"
            label="App settings"
            description="Android can delay alerts of an app in deep sleep"
            onPress={() => void Linking.openSettings()}
          />
        </SettingsSection>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
