const TOOLS_ON_LINK_NOTE = "Host tools don't link for you.";
const TOOLS_ON_WORK_NOTE =
  "When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.";

// A shell `gh pr create` or `glab mr create` that prints the PR URL links it (PullRequestSyncReactor).
const FORGE_CLI_LINK_NOTE =
  "Forge MCP tools do not link for you. A shell gh pr create or glab mr create can link the PR already. Call link_pull_request anyway: a repeat is safe.";
const FORGE_CLI_WORK_NOTE =
  "Do PR and CI work with the forge CLI (gh, az repos pr) or the forge MCP, then link each PR with link_pull_request, and watch it with watch_pull_request when asked.";

/** The pull request block for a provider whose T3 PR and CI work tools are switched off. */
export function forkPullRequestLinkingInstructions(
  instructions: string,
  workTools: boolean | undefined,
): string {
  return workTools === false
    ? instructions
        .replace(TOOLS_ON_LINK_NOTE, FORGE_CLI_LINK_NOTE)
        .replace(TOOLS_ON_WORK_NOTE, FORGE_CLI_WORK_NOTE)
    : instructions;
}
