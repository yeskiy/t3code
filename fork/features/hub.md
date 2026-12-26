# Hub

The hub lets a phone reach this PC from any network. The user runs the hub on an own server. The hub pairs two outgoing WebSockets and forwards encrypted bytes, so it cannot read or change a session.

The hub program lives in its own repository (`yeskiy/t3-hub`). This repository has the PC side, the shared transport, the client runtime part, and the settings. An app that supplies `HubGateway` can connect through a hub. Web, desktop, and `mobile-nitro` do not supply it, so they show a saved hub entry as blocked.

## Set up

1. Start a hub, and make a secret for this PC with the `new-pc` command of the hub.
2. In T3 Code, open **Settings > Sharing & access** and find **Hub**.
3. Enter the hub address, paste the PC secret, and select **Save**.
4. Wait until the status is **Connected**.
5. Select **Add phone**, and scan the code with the app on the phone.

The code works once and for 10 minutes. The dialog shows **Phone added** when the phone has its session. The phone is then in **Clients** on the same page, and the user revokes it there.

A PC accepts one hub. A save with a new address needs the secret of the new hub. **Forget this hub** removes the address and the secret, and keeps the key of the PC.

## Parts

| Part           | Files                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts      | `packages/contracts/src/forkHub.ts`                                                                                                   |
| Transport      | `packages/fork-hub-transport/` (Noise handshake, HTTP and WebSocket frames, local bridge)                                             |
| PC side        | `apps/server/src/fork/hub/` (`ForkHub.ts`, `hubAccess.ts`, `hubConfig.ts`, `hubRequest.ts`, `hubRpc.ts`)                              |
| Client runtime | `packages/client-runtime/src/fork/hub/` (`gateway.ts`, `hubProfile.ts`, `hubHttp.ts`, `nativeUrl.ts`)                                 |
| Settings       | `apps/web/src/fork/hub/` (`ForkHubSection.tsx`, `ForkHubPairDialog.tsx`, `useForkHubPairing.ts`, `forkHub.logic.ts`, `forkHubRpc.ts`) |

The PC keeps its state in `ServerSecretStore`, in the names `fork-hub-config`, `fork-hub-identity`, and `fork-hub-phones`.

## Connection of a client

A saved hub environment is a `BearerConnectionProfile` with a `hub` field: the hub address, the route, and the public key of the PC. The route is the random name of the PC on the hub. Both saved addresses are virtual: `https://<route>.t3-hub.invalid` and its `wss` form.

1. The driver takes the encrypted channel for the attempt, and the resolver calls `HubGateway.prepare`.
2. `prepare` opens the channel and gives the address to use. The virtual address is a correct answer.
3. When the last attempt or session on that channel ends, the driver calls `HubGateway.disconnect` once. Two sessions of one PC overlap for a short time when the app resumes, so the runtime counts them.

`setForkHubNativeUrl` changes the addresses that a native player opens (assets, preview tunnel, device streams). The default changes nothing.

## Trust rules

| Rule                                                                                                | Place                                       |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| A phone checks the public key of the PC from the QR code in each handshake                          | `packages/fork-hub-transport/src/secure.ts` |
| The PC accepts only known phone keys. Another key reaches two paths, and only while a code is open  | `hubAccess.ts`                              |
| A phone reaches only the listed paths                                                               | `hubAccess.ts`                              |
| A phone gets no `access:write` and no `relay:write`                                                 | `ForkHub.ts`                                |
| The PC secret is write-only. It goes only to the hub it was saved for                               | `forkHub.ts`, `ForkHub.ts`                  |
| A client never adds or uses another address that a hub PC reports                                   | `routes.ts` hooks                           |
| A client uses only a session that is bound to the key of the phone, and never sends a code unsigned | `hubProfile.ts`, `onboarding.ts` hooks      |
| A new QR code changes a saved environment only when the public key of the PC is the same            | `routes.ts` hooks                           |
| The route, a code, or a token is never in an error, a log, or a trace                               | `hubHttp.ts`, `hubRequest.ts`               |
| The settings page revokes a code that nobody used when the dialog closes or the page goes away      | `useForkHubPairing.ts`                      |

## Upstream hooks

Each hunk has a `// fork: hub` comment.

| File                                                                                            | Change                                                                                       |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `packages/contracts/package.json`                                                               | `./forkHub` export                                                                           |
| `packages/contracts/src/rpc.ts`                                                                 | Six methods in `WsRpcGroup`                                                                  |
| `packages/contracts/src/clientRpcPermissions.ts`                                                | The scope of each method                                                                     |
| `apps/server/src/ws.ts`                                                                         | The RPC handlers                                                                             |
| `apps/server/src/server.ts`                                                                     | `ForkHub.layer`                                                                              |
| `apps/server/src/http.ts`                                                                       | No request span for the hub host, because the host name holds the route                      |
| `apps/server/src/observability/RpcInstrumentation.ts`                                           | The metrics group of the methods                                                             |
| `apps/server/package.json`                                                                      | The transport dependency                                                                     |
| `pnpm-workspace.yaml`                                                                           | The pinned `ws` version of the transport                                                     |
| `packages/client-runtime/package.json`                                                          | `./fork-hub` export                                                                          |
| `packages/client-runtime/src/rpc/client.ts`                                                     | The status stream in the list of subscriptions                                               |
| `packages/client-runtime/src/rpc/http.ts`                                                       | `guardHubRequest` keeps the route out of errors and traces                                   |
| `packages/client-runtime/src/connection/catalog.ts`                                             | The `hub` field                                                                              |
| `packages/client-runtime/src/connection/onboarding.ts`                                          | Reads a hub link, saves the virtual address, needs a signed request, refuses an address edit |
| `packages/client-runtime/src/connection/resolver.ts`                                            | Uses the prepared address                                                                    |
| `packages/client-runtime/src/connection/driver.ts`                                              | Holds the channel for an attempt and for a check of another route                            |
| `packages/client-runtime/src/connection/routes.ts`                                              | No route check, no learned routes, the PC key as the address key, the label "Hub"            |
| `packages/client-runtime/src/connection/errors.ts`                                              | Texts for a PC behind a hub                                                                  |
| `packages/client-runtime/src/connection/presentation.ts`                                        | Shows "Hub" in place of the virtual address                                                  |
| `packages/client-runtime/src/state/environmentHttpAuth.ts`                                      | No route in the timeout error                                                                |
| `packages/client-runtime/src/state/assetUrlMinter.ts`, `previewTunnel.ts`, `deviceHubAccess.ts` | `forkHubNativeUrl` on the result                                                             |
| `apps/web/src/components/settings/ConnectionsSettings.tsx`                                      | Mounts `ForkHubSection` below the clients                                                    |

## Source of the copied code

The transport and the PC side are adapted from <https://github.com/njzydark/t3code>, commit `becfa9945b` (MIT). See `packages/fork-hub-transport/NOTICE.md`.
