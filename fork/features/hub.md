# Hub

The hub lets a phone reach this PC from any network. The user runs the hub on an own server. The hub pairs two outgoing WebSockets and forwards encrypted bytes, so it cannot read or change a session.

The hub program lives in its own repository (`yeskiy/t3-hub`). This repository has the PC side, the shared transport, the client runtime part, and the settings. An app that supplies `HubGateway` can connect through a hub. The Android fork build of `apps/mobile` supplies it. Web, desktop, and `mobile-nitro` do not, so they show a saved hub entry as blocked.

## Set up

1. Start a hub, and make a secret for this PC with the `new-pc` command of the hub.
2. In T3 Code, open **Settings > Sharing & access** and find **Hub**.
3. Enter the hub address, paste the PC secret, and select **Save**.
4. Wait until the status is **Connected**.
5. Select **Add phone**, and scan the code with the app on the phone.

The code works once and for 10 minutes. The dialog shows **Phone added** when the phone has its session. The phone is then in **Clients** on the same page, and the user revokes it there.

A PC accepts one hub. A save with a new address needs the secret of the new hub. **Forget this hub** removes the address and the secret, and keeps the key of the PC.

## Parts

| Part           | Files                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts      | `packages/contracts/src/forkHub.ts`                                                                                                                     |
| Transport      | `packages/fork-hub-transport/` (Noise handshake, HTTP and WebSocket frames, local bridge)                                                               |
| PC side        | `apps/server/src/fork/hub/` (`ForkHub.ts`, `hubAccess.ts`, `hubConfig.ts`, `hubRequest.ts`, `hubRpc.ts`)                                                |
| Alerts         | `apps/server/src/fork/hub/` (`ForkHubPush.ts`, `hubRegistrations.ts`, `hubPublisher.ts`, `hubAlerts.ts`, `t3AlertRules.ts`, `hubSeal.ts`, `hubSend.ts`) |
| Phone messages | `apps/server/src/fork/hub/hubMessage.ts`, `apps/server/src/fork/mcp/` (`phoneTools.ts`, `phoneHandlers.ts`)                                             |
| Client runtime | `packages/client-runtime/src/fork/hub/` (`gateway.ts`, `hubProfile.ts`, `hubHttp.ts`, `nativeUrl.ts`)                                                   |
| Android app    | `apps/mobile/src/fork/hub/`, `apps/mobile/fork/`, `apps/mobile/modules/t3-fork-hub/`, `apps/mobile/modules/t3-agent-notifications/.../fork/`            |
| Settings       | `apps/web/src/fork/hub/` (`ForkHubSection.tsx`, `ForkHubPairDialog.tsx`, `useForkHubPairing.ts`, `forkHub.logic.ts`, `forkHubRpc.ts`)                   |

The PC keeps its state in `ServerSecretStore`, in the names `fork-hub-config`, `fork-hub-identity`, `fork-hub-phones`, `fork-hub-push`, `fork-hub-push-state`, and `fork-hub-pending-removals`.

## Alerts

A phone registers with `fork.hub.push.register`. The PC then decides about each alert, encrypts it for that phone (RFC 8291), and gives it to the hub at `POST /v1/push`. The alerts follow the same rules as T3 Connect and run beside it.

1. `hubPublisher.ts` runs T3's own publisher (`AgentAwarenessRelay.makeWithSource`) a second time. A local client answers in place of the relay, so the hold, retry, snooze, and subagent rules stay in upstream code. The publisher runs only while a phone is registered and the hub is on.
2. `hubAlerts.ts` decides for one phone, as `FcmDeliveries.process` does in `infra/relay`. `t3AlertRules.ts` imports four files of `infra/relay` that need only contracts and shared code. It also holds copies of `androidAlertForState` and `androidAlertForAggregate`, because their file loads the database library.
3. `ForkHubPush.ts` keeps what each phone already got. A repeat goes only to a phone that the hub did not reach, and a restart repeats no alert.

| Answer of the hub                                | Result                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `200` with `sent`                                | The phone has the message                                                  |
| `200` with `unregistered`                        | The registration goes away                                                 |
| `401`                                            | The alerts stop until the hub settings change or the hub connects again    |
| `429`, `5xx`, no answer in 8 seconds, other text | T3's publisher repeats the update, first after 1 second, later each minute |
| Any other status                                 | The message is dropped                                                     |

The alert id stays the same in a repeat, so the phone shows the alert once.

After an upstream merge, run `infra/relay/src/fork/hub/hubAlerts.test.ts`. It runs the same scenes through the real `FcmDeliveries` and compares each message. If it fails, compare the copies in `t3AlertRules.ts` and `decideDelivery` with `FcmDeliveries.ts`. The test is in `infra/relay`, because the relay code brings the types of Cloudflare Workers, and these break the type check of the server.

## Messages from a thread

An agent sends a short text to the phone with the MCP tool `t3_notify_phone`. `ForkHubPush.notify` encrypts it and sends it on the same way as an alert. The publisher does not have to run.

| Subject     | Behavior                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| Text        | `message` has 1 to 600 characters, and `title` has 1 to 120. Without a title, the phone shows the thread title |
| Size        | A text that is too long for the phone or for one push ends with "..." after a whole character                  |
| Tap         | It opens the calling thread. An agent cannot name another thread                                               |
| Replacement | Each message has a random `alert_id` and no `alert_group`, so it replaces nothing and no alert replaces it     |
| Card        | The message has no `active` field, so the card stays as it is                                                  |
| Limit       | 5 messages in 10 minutes for each thread. Only a message that a phone got counts. A restart clears the count   |
| Failure     | One repeat after 1 second for `429`, `5xx`, or no answer. The PC never sends the text later                    |
| Settings    | It shows also with "Only when a thread needs you". It does not show while that thread is open on the phone     |

The phone cuts a text at 608 UTF-16 units, and most emoji have 2. For this reason a text of more than 304 emoji gets shorter.

The tool answers with the number of phones, or with one reason: no hub, no phone with alerts, the limit, or not sent. An MCP client outside a thread does not see the tool. The tool scope of a provider switches it with the group **Phone messages** (see `mcp-scope.md`).

## Alerts in the Android app

The user turns the alerts on in **Settings > Notifications**. Android asks for its permission only then. The PCs send through Firebase to the phone, so the build needs a Firebase config file (`T3CODE_ANDROID_GOOGLE_SERVICES_FILE`).

1. `createHubAlerts.ts` keeps the registration on each PC equal to the settings. It registers again in each new session, because a PC can lose a registration, and the answer brings the present card.
2. `HubPushKeys.kt` holds one key pair for the phone and one secret for each PC. A key in the Android Keystore encrypts them. It needs no unlock, so an alert shows on a locked screen. After a restart of the phone, Android starts no push before the first unlock.
3. `HubAlerts.kt` opens a message without JavaScript. The secret that opens it names the PC. Then it gives the message to T3's notification code.
4. `HubCards.kt` makes one card from the card of each PC. Waiting threads come first, then failed, running, and finished threads.

| Message                                               | Result                                            |
| ----------------------------------------------------- | ------------------------------------------------- |
| An alert up to 24 hours old                           | It shows once, also after a restart               |
| A card up to 10 minutes old                           | It replaces the older card of the same PC         |
| An alert with an older card                           | Only the alert shows                              |
| The time of an alert                                  | The time when the PC sent it, never a future time |
| The clock of the PC is more than 10 minutes ahead     | Nothing shows                                     |
| The PC is not in the list, or the alerts are off      | Nothing shows, because its secret is gone         |
| The message is not sealed, or has a text for Firebase | The app drops it before Firebase reads it         |

The hub sends the card with a lifetime of 0. Firebase does not limit such messages and never stores them, so they cannot push out stored alerts. A phone that is away misses a card, and the next card or alert brings the present state.

When the user turns the alerts off or signs out, the app removes the keys and its Firebase address first, then calls each connected PC. A PC that is away learns from Firebase that the address ended. If Firebase changes the address while the app is closed, the alerts stop until the app opens.

## Connection of a client

A saved hub environment is a `BearerConnectionProfile` with a `hub` field: the hub address, the route, and the public key of the PC. The route is the random name of the PC on the hub. Both saved addresses are virtual: `https://<route>.t3-hub.invalid` and its `wss` form.

1. The driver takes the encrypted channel for the attempt, and the resolver calls `HubGateway.prepare`.
2. `prepare` opens the channel and gives the address to use. The virtual address is a correct answer.
3. When the last attempt or session on that channel ends, the driver calls `HubGateway.disconnect` once. Two sessions of one PC overlap for a short time when the app resumes, so the runtime counts them.

A connection can die without a close event, for example while the app is in the background. When the app returns or the network changes, the app sends a ping frame on each open channel. A channel that gives no answer and no data for 2.5 seconds closes, and new requests wait for that result. A running upload gets 6 seconds, because it can hold the ping back.

The PC opens a new local connection for each WebSocket. A busy PC drops new loopback connections at times, so the connector dials again for up to 3 seconds. No byte of the request was sent before the connection opens.

`setForkHubNativeUrl` changes the addresses that a native player opens (assets, uploads, read-aloud audio, preview tunnel, browser and device streams). The default changes nothing.

## Sign-in of the Android app

The hub gives a session to a Google account of its allowlist. The app asks for it on the page **Add environment** and in **Settings > Environments > Hub**.

1. The app asks the hub for the start address. A hub that does not answer, or has no Google client, gives its text before the browser opens.
2. The browser opens the page of Google and returns through `<scheme>://hub-auth` with a code or an error.
3. The app sends the code and the PKCE verifier (Proof Key for Code Exchange) to the hub. It keeps the session in the Android Keystore storage.

`createHubSignIn.ts` holds the state and the verifier in memory only. If Android ends the app during the sign-in, the user starts again. The return link can come from the browser library, as a link event, or as the start link of the activity, so the first one with the correct state counts. A link still works after the user came back to the app without a result, because a browser can stay open in its own task.

The hub alone decides when a session ends. The clock of the phone can be wrong, so the app uses the expiry only to ask for a new session, at most once in an hour. The app asks when fewer than 15 days are left or when the session is 15 days old.

| Answer                                               | Result in the app                                              |
| ---------------------------------------------------- | -------------------------------------------------------------- |
| `401` with `sign_in`, or close code 4401             | The app deletes that session, if no newer one replaced it      |
| `401` of a proxy, `429`, `5xx`, a redirect, no reply | The session stays                                              |
| No session                                           | Each PC shows "Sign in to the hub again.", and no socket opens |
| A new sign-in                                        | Each saved PC connects again                                   |

A sign-out runs the handlers of `onHubSignOut`, deletes the session, and closes each channel. The saved PCs stay.

## Loopback bridge of the Android app

Native code cannot use the JavaScript transport. For each connected PC, the module `t3-fork-hub` runs a small server on `127.0.0.1`, and JavaScript carries each request through the hub. An address looks like `http://127.0.0.1:<port>/<secret>/<number>/api/assets/...`.

- The port and the secret stay the same until the app process ends. An address stays valid after a reconnect, and no other app can take the port.
- T3 does not load an image again while its address stays the same. For this reason the number grows on the next connection after a request was cut. The image cache uses the identity of the file, not the address, so a loaded image is not loaded again.
- While the PC is away, the server refuses each request.
- An address of a PC without a server loses its route, because Android gives the host name to the DNS server.
- The functions of the module run on own threads. The video module of Expo reads a video while it holds the thread that all Expo modules share, so a function on that thread would wait forever.

The server admits only these paths. The PC checks a signature or a ticket in each address, and the server passes no token and no cookie.

| Method           | Path                                                          | Check on the PC                    |
| ---------------- | ------------------------------------------------------------- | ---------------------------------- |
| `GET`, `HEAD`    | `/api/assets/<token>/...`                                     | Signed token, up to 1 hour         |
| `POST`           | `/api/attachments/upload/<token>`                             | Signed token with the size, 10 min |
| `GET`            | `/api/voice/synthesis/audio?token=`                           | Random token of one synthesis      |
| `GET`            | `/api/preview-stream/download`                                | `wsTicket`                         |
| `POST`           | `/api/preview-stream/upload`                                  | `wsTicket`                         |
| `GET` upgrade    | `/api/preview-stream/ws`, `/api/preview/tunnel`               | `wsTicket`                         |
| `GET`, upgrade   | `/api/device-hub/vendor/...`                                  | `wsTicket`                         |
| `POST`,`OPTIONS` | `/api/device-hub/vendor/.../webrtc/offer`, `.../webrtc/close` | `wsTicket`                         |
| `POST`           | `/api/device-hub/vendor/serve-(sim or emu)/api/screenshot`    | `wsTicket`                         |

A page in a web view can read the secret from its own address. The secret opens no path by itself, so the page reaches only the files of its own signed address. Each response has a `sandbox` policy, so a page has no origin, no cookies, no storage, and no service worker, and pages of two PCs share nothing.

## Trust rules

| Rule                                                                                                                  | Place                                              |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| A phone checks the public key of the PC from the QR code in each handshake                                            | `packages/fork-hub-transport/src/secure.ts`        |
| The PC accepts only known phone keys. Another key reaches two paths, and only while a code is open                    | `hubAccess.ts`                                     |
| A phone reaches only the listed paths                                                                                 | `hubAccess.ts`                                     |
| A phone gets no `access:write` and no `relay:write`                                                                   | `ForkHub.ts`                                       |
| The PC secret is write-only. It goes only to the hub it was saved for                                                 | `forkHub.ts`, `ForkHub.ts`                         |
| A client never adds or uses another address that a hub PC reports                                                     | `routes.ts` hooks                                  |
| A client uses only a session that is bound to the key of the phone, and never sends a code unsigned                   | `hubProfile.ts`, `onboarding.ts` hooks             |
| A new QR code changes a saved environment only when the public key of the PC is the same                              | `routes.ts` hooks                                  |
| The route, a code, or a token is never in an error, a log, or a trace                                                 | `hubHttp.ts`, `hubRequest.ts`                      |
| The app never gives a request for a PC to the native network. Native media loaders get no route                       | `hubFetch.ts`, `hubBridge.ts` of the app           |
| Another app cannot use the loopback bridge: 256-bit secret, `Host` check, path list, own limits                       | `HubBridgeGate.kt`, `HubListener.kt`               |
| A page from a PC gets no origin on the phone                                                                          | `HubConnection.kt`                                 |
| The server learns how a web view asked for an MCP app, so it can withhold the proof from a script                     | `packages/fork-hub-transport/src/node.ts`          |
| The hub session goes only to the hub of the build, and no sign-in call follows a redirect                             | `hubAuth.ts` of the app                            |
| A return link needs the state of the last sign-in, and its code goes to the hub once                                  | `createHubSignIn.ts` of the app                    |
| A refused session never deletes a newer one                                                                           | `createHubSession.ts` of the app                   |
| No session, code, verifier, or state is in an error or a log                                                          | `hubAuth.ts`, `hubRuntime.ts` of the app           |
| A pairing link from outside only fills the form, and the link must name the hub of the build                          | `hubRuntime.ts`, `hubPairing.ts` of the app        |
| A push registration belongs to the session that calls, needs `orchestration:read`, and ends with it                   | `ForkHubPush.ts`                                   |
| The PC checks the session before each send                                                                            | `ForkHubPush.ts`                                   |
| A phone replaces the registration of an older session only with the same random ids and token                         | `ForkHubPush.ts`                                   |
| The app takes only a sealed message, also when Google Play services could show a clear one by itself                  | `HubAlerts.kt`, `withForkManifest.cjs`             |
| The secret that opens a message names the PC, so a PC cannot send an alert for another PC                             | `HubAlerts.kt`                                     |
| The private alert key never reaches JavaScript, a log, or a backup                                                    | `HubPushKeys.kt`, `T3ForkHubAlertsModule.kt`       |
| A sign-out and a removed PC end the secret on the phone first                                                         | `createHubAlerts.ts`, `HubPushKeys.kt`             |
| The hub gets only the FCM token, the app id, the kind, and the sealed text                                            | `hubSeal.ts`, `hubSend.ts`                         |
| The PC secret goes only to the saved address. The PC follows no redirect                                              | `hubSend.ts`                                       |
| The hub cannot stop the server: each send has a time limit, a size limit, and no error that escapes                   | `hubSend.ts`, `ForkHubPush.ts`                     |
| The thread of a phone message comes from the MCP credential, never from a parameter                                   | `phoneHandlers.ts`                                 |
| The text of a phone message is never in a log, a trace, a metric, or an error. The thread history holds the tool call | `hubMessage.ts`, `ForkHubPush.ts`, `phoneTools.ts` |
| Alert text, a token, or a key is never in a log or a trace. The second publisher writes neither                       | `hubPublisher.ts`, `hubSend.ts`                    |
| The second publisher cannot read or change the state of T3 Connect                                                    | `hubPublisher.ts`                                  |
| The settings page revokes a code that nobody used when the dialog closes or the page goes away                        | `useForkHubPairing.ts`                             |

## Upstream hooks

Each hunk has a `// fork: hub` comment.

| File                                                                                            | Change                                                                                             |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `packages/contracts/package.json`                                                               | `./forkHub` export                                                                                 |
| `packages/contracts/src/rpc.ts`                                                                 | Six methods in `WsRpcGroup`                                                                        |
| `packages/contracts/src/clientRpcPermissions.ts`                                                | The scope of each method                                                                           |
| `apps/server/src/ws.ts`                                                                         | The RPC handlers                                                                                   |
| `apps/server/src/server.ts`                                                                     | `ForkHub.layer` and `ForkHubPush.layer`                                                            |
| `apps/server/src/http.ts`                                                                       | No request span for the hub host, because the host name holds the route                            |
| `apps/server/src/observability/RpcInstrumentation.ts`                                           | The metrics group of the methods                                                                   |
| `apps/server/src/mcp/McpHttpServer.ts`                                                          | Registers the tool `t3_notify_phone`                                                               |
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`                                    | The tool in the read-only list, so plan mode does not ask                                          |
| `packages/shared/src/t3McpToolPresentation.ts`                                                  | The name of the tool in the work log. Antigravity also reads its list of T3 tools here             |
| `evals/mcp-tool-use/run.ts`                                                                     | The tool in the list of the eval harness                                                           |
| `apps/server/package.json`                                                                      | The transport dependency                                                                           |
| `pnpm-workspace.yaml`                                                                           | The pinned `ws` version of the transport                                                           |
| `packages/client-runtime/package.json`                                                          | `./fork-hub` export                                                                                |
| `packages/client-runtime/src/rpc/client.ts`                                                     | The status stream in the list of subscriptions                                                     |
| `packages/client-runtime/src/rpc/http.ts`                                                       | `guardHubRequest` keeps the route out of errors and traces                                         |
| `packages/client-runtime/src/connection/catalog.ts`                                             | The `hub` field                                                                                    |
| `packages/client-runtime/src/connection/onboarding.ts`                                          | Reads a hub link, saves the virtual address, needs a signed request, refuses an address edit       |
| `packages/client-runtime/src/connection/resolver.ts`                                            | Uses the prepared address                                                                          |
| `packages/client-runtime/src/connection/driver.ts`                                              | Holds the channel for an attempt and for a check of another route                                  |
| `packages/client-runtime/src/connection/routes.ts`                                              | No route check, no learned routes, no address edit, the PC key as the address key, the label "Hub" |
| `packages/client-runtime/src/connection/errors.ts`                                              | Texts for a PC behind a hub                                                                        |
| `packages/client-runtime/src/connection/diagnosis.ts`                                           | The reason and the next step for a failure at the hub                                              |
| `packages/client-runtime/src/connection/presentation.ts`                                        | Shows "Hub" in place of the virtual address                                                        |
| `packages/client-runtime/src/state/environmentHttpAuth.ts`                                      | No route in the timeout error                                                                      |
| `packages/client-runtime/src/state/assetUrlMinter.ts`, `previewTunnel.ts`, `deviceHubAccess.ts` | `forkHubNativeUrl` on the result                                                                   |
| `packages/client-runtime/src/voice-input/environment.ts`                                        | `forkHubNativeUrl` on the address of the read-aloud audio                                          |
| `apps/mobile/src/features/browser/PreviewStreamWebView.tsx`                                     | `forkHubNativeUrl` on the address of a PDF in a browser tab                                        |
| `apps/mobile/modules/t3-preview-tunnel/.../T3TunnelWebView.kt`                                  | The tunnel does not send the pages of the loopback bridge to a PC                                  |
| `apps/mobile/app.config.ts`                                                                     | Own identity of the fork build                                                                     |
| `apps/mobile/index.ts`, `package.json`, `metro.config.js`                                       | Installs the transport before the app loads                                                        |
| `apps/mobile/src/connection/platform.ts`                                                        | Supplies `HubGateway`                                                                              |
| `apps/mobile/src/native/nativeWebSocket.ts`                                                     | A connecting hub socket has no native id to cancel                                                 |
| `apps/mobile/src/App.tsx`, `src/lib/appLinking.ts`                                              | Hub links and the scheme of the build                                                              |
| `apps/mobile/src/lib/authClientMetadata.ts`                                                     | The app name in **Clients** on the PC                                                              |
| `apps/mobile/src/features/connection/ConnectionsNewRouteScreen.tsx`                             | Shows `HubPairingForm`, and exports the scan card                                                  |
| `apps/mobile/src/features/voice-input/voiceDestination.ts`                                      | Speech requests use the transport                                                                  |
| `apps/mobile/src/features/settings/SettingsEnvironmentsRouteScreen.tsx`                         | Mounts `HubAccountSection` above the PCs                                                           |
| `apps/mobile/src/features/settings/SettingsScheduledTasksRouteScreen.tsx`                       | No webhook address of a hub PC, because it holds the route                                         |
| `apps/mobile/src/features/settings/SettingsRouteScreen.tsx`                                     | Shows the Notifications page in the list without T3 Connect                                        |
| `apps/mobile/src/features/settings/SettingsNotificationsRouteScreen.tsx`                        | Shows `HubNotificationsScreen`                                                                     |
| `apps/mobile/modules/t3-agent-notifications/.../AgentNotifications.kt`                          | Refuses a clear message, opens a sealed one, keeps the card without a new one, shows the PC time   |
| `apps/mobile/modules/t3-agent-notifications/expo-module.config.json`                            | The module `T3ForkHubAlerts`                                                                       |
| `knip.jsonc`                                                                                    | The config plugin in `apps/mobile/fork`                                                            |
| `apps/mobile/src/components/CompactBrandTitle.tsx`                                              | The app name in place of the T3 wordmark                                                           |
| `apps/web/src/components/settings/ConnectionsSettings.tsx`                                      | Mounts `ForkHubSection` below the clients                                                          |

## Source of the copied code

The transport and the PC side are adapted from <https://github.com/njzydark/t3code>, commit `becfa9945b` (MIT). `hubSeal.ts` is adapted from <https://github.com/bur4kbey/t3code>, commit `8ef3081695` (MIT), file `apps/server/src/push/webPushEncryption.ts`. `HubCards.kt` is adapted from <https://github.com/danielphan/t3code>, commit `5fea717ced` (MIT). See `packages/fork-hub-transport/NOTICE.md`.
