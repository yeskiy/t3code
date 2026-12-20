import { assert, describe, it } from "@effect/vitest";

import {
  buildRuntimeInstructions,
  PULL_REQUEST_LINKING_INSTRUCTIONS,
} from "../server/runtimeInstructions.ts";
import { forkPullRequestLinkingInstructions } from "./pullRequestLinking.ts";

describe("forkPullRequestLinkingInstructions", () => {
  it("keeps the upstream block while the PR work tools are on", () => {
    assert.equal(
      forkPullRequestLinkingInstructions(PULL_REQUEST_LINKING_INSTRUCTIONS, true),
      PULL_REQUEST_LINKING_INSTRUCTIONS,
    );
    assert.equal(
      buildRuntimeInstructions({ harness: "Codex", pullRequestWorkTools: true }),
      buildRuntimeInstructions({ harness: "Codex" }),
    );
  });

  it("points PR and CI work at the forge CLI while the PR work tools are off", () => {
    const off = forkPullRequestLinkingInstructions(PULL_REQUEST_LINKING_INSTRUCTIONS, false);
    assert.notInclude(off, "When pull_request_* tools are listed");
    assert.notInclude(off, "pull_request_create links for you");
    assert.notInclude(off, "Host tools don't link for you.");
    assert.include(off, "Do PR and CI work with the forge CLI (gh, az repos pr) or the forge MCP");
    assert.include(off, "Call link_pull_request anyway: a repeat is safe.");
    assert.include(off, "Delegated children never watch");
    assert.include(off, "call link_issue for each issue");
    assert.isTrue(off.startsWith("<pull_request_linking>\n"));
    assert.isTrue(off.endsWith("\n</pull_request_linking>"));
    assert.include(
      buildRuntimeInstructions({ harness: "Codex", pullRequestWorkTools: false }),
      off,
    );
  });
});
