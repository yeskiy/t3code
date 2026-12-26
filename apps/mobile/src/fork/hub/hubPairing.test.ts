import { buildHubPairLink } from "@t3tools/contracts/forkHub";
import { expect, it } from "vite-plus/test";

import { readHubPairing } from "./hubPairing";

const HUB = "https://hub.example.org";
const address = {
  hubUrl: HUB,
  route: "0123456789abcdef".repeat(2),
  peerId: "12D3KooW" + "A".repeat(44),
};
const LINK = buildHubPairLink(address, "one-time-code");
const link = (name: string, value: string | null) => {
  const fields = new URLSearchParams(LINK.split("#")[1]);
  if (value === null) fields.delete(name);
  else fields.set(name, value);
  return `t3fork://hub-pair#${fields}`;
};

it.each([LINK, `  ${LINK}\n`, buildHubPairLink(address, "one-time-code", "other")])(
  "accepts the link %#",
  (text) => {
    expect(readHubPairing(text, HUB)).toEqual({ ok: true, pairingUrl: text.trim() });
  },
);

it.each([
  [
    "another hub",
    link("hub", "https://other.example"),
    /another hub\. This app uses hub\.example\.org$/,
  ],
  ["a newer version", link("v", "2"), /needs a newer app$/],
  ["no token", link("token", null), /not a pairing code/],
  ["a bad route", link("route", "x"), /not a pairing code/],
  ["a bad key", link("peer", "x"), /not a pairing code/],
  ["a direct link", "https://192.168.1.10:3773/#token=one-time-code", /not a pairing code/],
  ["no text", "", /not a pairing code/],
])("refuses a link with %s", (_name, text, message) => {
  const result = readHubPairing(text, HUB);
  expect(result).toEqual({ ok: false, message: expect.stringMatching(message) });
  expect(JSON.stringify(result)).not.toMatch(
    /one-time-code|0123456789abcdef|12D3KooW|other\.example/,
  );
});
