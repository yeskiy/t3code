import { expect, it } from "vite-plus/test";

import { hubWebhookAddress } from "./hubWebhook";

const HUB_PC = `https://${"0123456789abcdef".repeat(2)}.t3-hub.invalid`;

it("shows no address for a hub PC, and changes no other address", () => {
  const shown = hubWebhookAddress({ url: null }, HUB_PC);
  expect(shown).toMatchObject({
    copyable: false,
    note: "Copy the webhook URL in T3 Code on the PC",
  });
  expect(JSON.stringify(shown)).not.toMatch(/t3-hub|0123/);
  expect(hubWebhookAddress({ url: "https://public.example/x" }, HUB_PC)).toBeNull();
  expect(hubWebhookAddress({ url: null }, "http://192.168.1.5:3773")).toBeNull();
  expect(hubWebhookAddress({ url: null }, null)).toBeNull();
});
