/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { parseHubPairLink } from "@t3tools/contracts/forkHub";
import * as Atom from "effect/reactivity/Atom";

/** The text of the link field. It holds a one-time code, so it never goes into the navigation. */
export const pairingLinkAtom = Atom.make("").pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:hub-pairing-link"),
);

const NOT_A_CODE =
  "This is not a pairing code for this app. On the PC, open Settings, Sharing & access, and select Add phone";

const parse = (text: string) => {
  try {
    return parseHubPairLink(text);
  } catch {
    return null;
  }
};

const versionOf = (text: string) =>
  /^[a-z][\w+.-]*:\/\/hub-pair[^#]*#(.*)$/i.test(text)
    ? new URLSearchParams(text.slice(text.indexOf("#") + 1)).get("v")
    : null;

export type HubPairing =
  | { readonly ok: true; readonly pairingUrl: string }
  | { readonly ok: false; readonly message: string };

/** Checks a scanned or pasted link. No message repeats a part of the text. */
export function readHubPairing(text: string, hub: string): HubPairing {
  const pairingUrl = text.trim();
  const link = parse(pairingUrl);
  if (link?.hubUrl === hub) return { ok: true, pairingUrl };
  if (link)
    return {
      ok: false,
      message: `This QR code belongs to another hub. This app uses ${new URL(hub).host}`,
    };
  return {
    ok: false,
    message: /^[2-9]\d*$|^1\d+$/.test(versionOf(pairingUrl) ?? "")
      ? "This QR code needs a newer app"
      : NOT_A_CODE,
  };
}
