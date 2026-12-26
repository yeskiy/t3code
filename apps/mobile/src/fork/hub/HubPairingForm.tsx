/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import * as Atom from "effect/reactivity/Atom";
import * as Effect from "effect/Effect";
import { useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { PairingScanCard } from "../../features/connection/ConnectionsNewRouteScreen";
import { workspaceHasColumns } from "../../features/layout/workspace/workspace-selection-store";
import { SettingsScreen } from "../../features/settings/components/SettingsScreen";
import { leaveSettingsPage } from "../../features/settings/settings-navigation";
import { cn } from "../../lib/cn";
import { pairEnvironment } from "../../state/use-remote-environment-registry";
import { HubSignInButton } from "./HubSignInButton";
import { hubBuild } from "./hubBuild";
import { prepareHub } from "./hubGateway";
import { pairingLinkAtom, readHubPairing } from "./hubPairing";
import { hubSessionAtom } from "./hubSession";

const HELP =
  "On the PC, open Settings, Sharing & access, and select Add phone. A code works once, for 10 minutes. Scan one code for each PC";

// The first key of a phone takes seconds, so it starts before the user has a code.
const preparationAtom = Atom.make(Effect.promise(() => prepareHub().catch(() => undefined))).pipe(
  Atom.withLabel("fork:hub-preparation"),
);

const STAGE_LABEL = {
  idle: "Connect",
  preparing: "Preparing this phone",
  connecting: "Connecting",
} as const;

/** Adds a PC with the QR code or the link from its settings page. */
export function HubPairingForm() {
  const link = useAtomValue(pairingLinkAtom);
  const setLink = useAtomSet(pairingLinkAtom);
  const signedOut = useAtomValue(hubSessionAtom) === "signed-out";
  useAtomValue(preparationAtom);
  const [stage, setStage] = useState<keyof typeof STAGE_LABEL>("idle");
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const busy = useRef(false);
  const mounted = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the one-time code must not stay in memory after the form closes
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setLink("");
    };
  }, [setLink]);

  const connect = async (text: string) => {
    if (busy.current) return;
    busy.current = true;
    setScanning(false);
    setError(null);
    const pairing = readHubPairing(text, hubBuild()?.url ?? "");
    const pair = async (pairingUrl: string) => {
      setStage("preparing");
      await prepareHub().catch(() => undefined);
      setStage("connecting");
      return pairEnvironment(pairingUrl);
    };
    const outcome = pairing.ok
      ? await pair(pairing.pairingUrl)
      : { ok: false, error: pairing.message };
    busy.current = false;
    if (!mounted.current) return;
    setLink("");
    setStage("idle");
    setError(outcome.error);
    void Haptics.notificationAsync(
      outcome.ok
        ? Haptics.NotificationFeedbackType.Success
        : Haptics.NotificationFeedbackType.Error,
    );
    if (!outcome.ok || !navigation.isFocused()) return;
    if (navigation.canGoBack())
      leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
    else navigation.dispatch(StackActions.replace("Home"));
  };

  const startScan = async () => {
    const permission = await requestCameraPermission();
    if (permission.granted) {
      setError(null);
      setScanning(true);
    } else if (!permission.canAskAgain)
      Dialog.alert(
        "Camera access needed",
        "This app has no access to the camera. Turn it on in Settings",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Open Settings", onPress: () => void Linking.openSettings() },
        ],
      );
  };

  return (
    <SettingsScreen title="Add environment">
      <ScreenScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: signedOut ? 16 : 4,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        {signedOut ? (
          <View collapsable={false} className="gap-6.5">
            <Text className="px-4 text-base text-foreground">
              Sign in to the hub, then add a PC
            </Text>
            <HubSignInButton />
          </View>
        ) : (
          <View collapsable={false} className="gap-6.5">
            <PairingScanCard
              compact={false}
              hint="Scan the code from Add phone on the PC"
              cameraActive={
                scanning && focused && stage === "idle" && cameraPermission?.granted === true
              }
              onScan={({ data }) => void connect(data)}
              onScanPress={() => {
                if (stage === "idle") void startScan();
              }}
            />
            <View collapsable={false} className="gap-2">
              <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
                Or paste the pairing link
              </Text>
              <View
                collapsable={false}
                className={cn(
                  "overflow-hidden rounded-[26px] border-continuous border bg-grouped-card px-4",
                  error ? "border-danger-foreground" : "border-transparent",
                )}
              >
                <AppTextInput
                  accessibilityLabel="Pairing link"
                  placeholder="Pairing link"
                  value={link}
                  onChangeText={(value) => {
                    setLink(value);
                    setError(null);
                  }}
                  onSubmitEditing={() => {
                    if (link.trim()) void connect(link);
                  }}
                  editable={stage === "idle"}
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect={false}
                  importantForAutofill="no"
                  returnKeyType="go"
                  textAlignVertical="center"
                  className="min-h-[48px] rounded-none border-0 bg-transparent p-0 text-base leading-[23px]"
                />
              </View>
              <Text
                accessibilityLiveRegion="polite"
                className={cn(
                  "px-4 text-sm leading-normal",
                  error ? "text-danger-foreground" : "text-foreground-muted",
                )}
              >
                {error ?? HELP}
              </Text>
            </View>
            <Button
              fullWidth
              tone="primary"
              label={STAGE_LABEL[stage]}
              loading={stage !== "idle"}
              disabled={link.trim().length === 0}
              onPress={() => void connect(link)}
            />
          </View>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
