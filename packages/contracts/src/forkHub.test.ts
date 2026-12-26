import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  buildHubPairLink,
  ForkHubPushRegisterInput,
  ForkHubUpdateInput,
  parseHubPairLink,
} from "./forkHub.ts";

const address = {
  hubUrl: "https://hub.example.com",
  route: "0123456789abcdef0123456789abcdef",
  peerId: "12D3KooWExampleExampleExampleExample",
};
const link = buildHubPairLink(address, "AB+C/1&2");
const isUpdate = Schema.decodeUnknownExit(ForkHubUpdateInput);
const isRegistration = Schema.decodeUnknownExit(ForkHubPushRegisterInput);

describe("hub pairing link", () => {
  it.each([link, ` ${link.replace("t3fork:", "com.example.t3-dev:")}\n`])("reads %j", (value) => {
    expect(parseHubPairLink(value)).toEqual({ ...address, token: "AB+C/1&2" });
  });

  it("accepts plain HTTP only on this computer", () => {
    const local = { ...address, hubUrl: "http://127.0.0.1:8788" };
    expect(parseHubPairLink(buildHubPairLink(local, "ABC"))).toEqual({ ...local, token: "ABC" });
  });

  it.each(["https://pc.example.com/pair#token=ABC", "t3fork://hub-pairing#v=1", "ABC", ""])(
    "leaves %j to the normal pairing",
    (value) => expect(parseHubPairLink(value)).toBeNull(),
  );

  it.each([
    ["another version", link.replace("v=1", "v=2")],
    ["a short route", link.replace(address.route, address.route.slice(1))],
    ["no token", link.replace(/&token=.*$/, "")],
    ["no fragment", "t3fork://hub-pair"],
    ["a hub path", link.replace("hub.example.com", "hub.example.com%2Fv1")],
    ["a hub user", link.replace("hub.example.com", "user%40hub.example.com")],
    ["plain HTTP on a public name", link.replace("https%3A", "http%3A")],
    ["a broken peer", link.replace(address.peerId, "short")],
  ])("refuses a hub link with %s", (_name, value) => {
    expect(() => parseHubPairLink(value)).toThrow("address");
  });
});

describe("hub inputs", () => {
  const secret = `t3pc_${address.route}_${"a".repeat(64)}`;

  it("accepts only a complete PC secret", () => {
    const input = { hubUrl: address.hubUrl, enabled: true };
    expect(isUpdate({ ...input, secret })._tag).toBe("Success");
    expect(isUpdate(input)._tag).toBe("Success");
    expect(isUpdate({ ...input, secret: secret.slice(1) })._tag).toBe("Failure");
    expect(isUpdate({ ...input, secret: secret.slice(0, -1) })._tag).toBe("Failure");
  });

  it("accepts only complete push keys", () => {
    const input = {
      deviceId: "device",
      userId: "user",
      token: "fcm",
      package: "com.example.t3fork",
      publicKey: "B".repeat(87),
      authSecret: "A".repeat(22),
      preferences: {
        liveActivitiesEnabled: true,
        notificationsEnabled: true,
        notifyOnApproval: true,
        notifyOnInput: true,
        notifyOnCompletion: true,
        notifyOnFailure: true,
      },
    };
    expect(isRegistration(input)._tag).toBe("Success");
    expect(isRegistration({ ...input, publicKey: "B".repeat(86) })._tag).toBe("Failure");
    expect(isRegistration({ ...input, authSecret: "A".repeat(23) })._tag).toBe("Failure");
    expect(isRegistration({ ...input, package: "t3fork" })._tag).toBe("Failure");
  });
});
