/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useAtomValue } from "@effect/atom-react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { hubSignInAtom, signInToHub } from "./hubAccount";

/** Opens the Google sign-in in the browser, and shows why the last one failed. */
export function HubSignInButton() {
  const { busy, error } = useAtomValue(hubSignInAtom);
  return (
    <View collapsable={false} className="gap-3">
      <Button
        fullWidth
        tone="primary"
        label={busy ? "Waiting for Google" : "Sign in with Google"}
        loading={busy}
        onPress={() => void signInToHub()}
      />
      {error ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="px-4 text-sm leading-normal text-danger-foreground"
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}
