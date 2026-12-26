import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { shouldHandleAppLink, takeCachedAndroidNotificationPath } from "../../lib/appLinking";
import { saveHubBuild } from "./hubBuild";

beforeEach(() => saveHubBuild({ url: "https://hub.example.org", scheme: "t3fork", name: "App" }));
afterEach(() => saveHubBuild(null));

const cachedPath = (url: string) =>
  takeCachedAndroidNotificationPath({ getLinkingURL: () => url, clearInitialURL: () => {} });

it.each([
  ["t3fork://hub-pair#v=1&token=x", false],
  ["other://hub-pair#v=1&token=x", false],
  ["t3fork://hub-auth?code=x", false],
  ["t3fork://", false],
  ["t3fork://hub-pairing", true],
  ["t3fork://threads/env/thread?prompt=t3fork://hub-pair", true],
])("gives the navigation the link %s: %s", (url, handled) => {
  expect(shouldHandleAppLink(url, true)).toBe(handled);
});

it("opens a tapped alert with the scheme of this build", () => {
  expect(cachedPath("t3fork://threads/env/thread")).toBe("/threads/env/thread");
  expect(cachedPath("t3code-dev://threads/env/thread")).toBe("/threads/env/thread");
  expect(cachedPath("foreign://threads/env/thread")).toBeUndefined();
});

it("changes nothing in a build without the fork identity", () => {
  saveHubBuild(null);
  expect(shouldHandleAppLink("t3fork://hub-pair#v=1", true)).toBe(true);
  expect(cachedPath("t3fork://threads/env/thread")).toBeUndefined();
});
