import type { WebhookAddress } from "@t3tools/client-runtime/webhook-address";
import type { ScheduledTaskWebhookEndpoint } from "@t3tools/contracts/scheduledTask";
import { hubRouteFromUrl } from "@t3tools/fork-hub-transport/protocol";

/** The address of a hub PC holds the secret route, and no other program can open it. */
export const hubWebhookAddress = (
  { url }: Pick<ScheduledTaskWebhookEndpoint, "url">,
  httpBaseUrl: string | null,
): WebhookAddress | null =>
  url === null && httpBaseUrl !== null && hubRouteFromUrl(httpBaseUrl)
    ? {
        address: "Not available through the hub",
        copyable: false,
        note: "Copy the webhook URL in T3 Code on the PC",
      }
    : null;
