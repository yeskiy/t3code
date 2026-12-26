import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";

/** The name of this build in place of the T3 wordmark. The narrow column has no room for "(...)". */
export function ForkBrandTitle(props: { readonly name: string; readonly offset: number }) {
  const { scale } = useAndroidControlSizing();
  return (
    <Text
      accessibilityLabel={props.name}
      accessibilityRole="header"
      aria-level={1}
      maxFontSizeMultiplier={1.4}
      numberOfLines={1}
      className="shrink font-t3-medium text-foreground"
      style={{ fontSize: 20 * scale, marginLeft: props.offset }}
    >
      {props.name.replace(/ \(.*$/, "")}
    </Text>
  );
}
