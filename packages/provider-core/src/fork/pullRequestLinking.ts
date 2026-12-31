const LINK_FAILURE_NOTE = "Report failures.";
const KEEP_OPEN_NOTE =
  "To keep this thread open, pass settleThread:false on pull_request_merge or t3_thread_organize unsettle before a CLI merge.";
const TOOLS_ON_WORK_NOTE =
  "Use listed pull_request_* tools, ci_logs and ci_rerun, not forge CLIs, unless asked. pull_request_create links for you.";

// A shell `gh pr create` or `glab mr create` that prints the PR URL links it (PullRequestSyncReactor).
const FORGE_CLI_LINK_NOTE =
  "Forge MCP tools do not link for you. A shell gh pr create or glab mr create can link the PR already. Call link_pull_request anyway: a repeat is safe.";
const FORGE_CLI_KEEP_OPEN_NOTE =
  "To keep this thread open, t3_thread_organize unsettle before a merge.";
const FORGE_CLI_WORK_NOTE =
  "Do PR and CI work with the forge CLI (gh, az repos pr) or the forge MCP, then link each PR with link_pull_request, and watch it with watch_pull_request when asked.";

/** The pull request block for a provider whose T3 PR and CI work tools are switched off. */
export function forkPullRequestLinkingInstructions(
  instructions: string,
  workTools: boolean | undefined,
): string {
  return workTools === false
    ? instructions
        .replace(LINK_FAILURE_NOTE, `${FORGE_CLI_LINK_NOTE} ${LINK_FAILURE_NOTE}`)
        .replace(KEEP_OPEN_NOTE, FORGE_CLI_KEEP_OPEN_NOTE)
        .replace(TOOLS_ON_WORK_NOTE, FORGE_CLI_WORK_NOTE)
    : instructions;
}
