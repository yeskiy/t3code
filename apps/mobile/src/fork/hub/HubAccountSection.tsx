/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useAtomValue } from "@effect/atom-react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { HubSignInButton } from "./HubSignInButton";
import { signOutOfHub } from "./hubAccount";
import { hubBuild } from "./hubBuild";
import { hubStateAtom } from "./hubGateway";
import { reconnectHubPcs } from "./hubRuntime";
import { hubSessionAtom } from "./hubSession";

const confirmSignOut = () =>
  Dialog.alert(
    "Sign out of the hub?",
    "Your PCs stay in the list. You cannot reach them until you sign in again",
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign out",
        style: "destructive",
        onPress: () =>
          void signOutOfHub().catch(() =>
            Dialog.alert("Could not sign out", "Restart the app, then try again"),
          ),
      },
    ],
  );

/** The hub sign-in above the list of PCs. A build without the fork identity has none. */
export function HubAccountSection() {
  const session = useAtomValue(hubSessionAtom);
  const unreachable = useAtomValue(hubStateAtom) === "unreachable";
  const build = hubBuild();
  if (!build || session === "loading") return null;
  const host = new URL(build.url).host;
  return (
    <View collapsable={false} className="mb-5">
      <SettingsSection title="Hub">
        {session === "signed-out" ? (
          <View className="gap-1 pb-4">
            <ListRowLayout
              icon="person.crop.circle"
              label="Sign in to reach your PCs"
              description={host}
            />
            <View className="px-4">
              <HubSignInButton />
            </View>
          </View>
        ) : (
          <>
            <ListRowLayout
              icon={unreachable ? "wifi.slash" : "person.crop.circle"}
              label={unreachable ? "The hub does not answer" : "Signed in"}
              description={unreachable ? "Check the internet connection of this phone" : host}
            />
            {unreachable ? (
              <ListActionRow icon="arrow.clockwise" label="Try again" onPress={reconnectHubPcs} />
            ) : null}
            <ListActionRow
              icon="xmark.circle"
              label="Sign out"
              tone="danger"
              onPress={confirmSignOut}
            />
          </>
        )}
      </SettingsSection>
    </View>
  );
}
