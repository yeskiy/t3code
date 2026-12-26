import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveAssetUrl } from "../../state/assetUrlMinter.ts";
import { setForkHubNativeUrl } from "./gateway.ts";

describe("setForkHubNativeUrl", () => {
  afterEach(() => setForkHubNativeUrl((url) => url));

  it("changes the final address of an asset", () => {
    const base = "https://pc.example.test/";
    expect(resolveAssetUrl(base, "/api/assets/a.png?sig=1")).toBe(
      "https://pc.example.test/api/assets/a.png?sig=1",
    );
    setForkHubNativeUrl((url) => url.replace("https://pc.example.test", "http://127.0.0.1:9/key"));
    expect(resolveAssetUrl(base, "/api/assets/a.png?sig=1")).toBe(
      "http://127.0.0.1:9/key/api/assets/a.png?sig=1",
    );
  });
});
