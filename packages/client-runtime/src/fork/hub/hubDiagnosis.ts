import type { ConnectionDiagnosis, ConnectionDiagnosisInput } from "../../connection/diagnosis.ts";
import { presentConnectionState } from "../../connection/presentation.ts";
import { HUB_FAILURE_TEXT } from "./gateway.ts";

/** What failed on the way through the hub. Null for a failure of the PC or of another route. */
export function hubDiagnosis({ state }: ConnectionDiagnosisInput): ConnectionDiagnosis | null {
  const text = Object.values(HUB_FAILURE_TEXT).find(
    ({ detail }) => detail === state.lastFailure?.detail,
  );
  return text
    ? {
        headline: text.detail,
        retryAttempt: presentConnectionState(state).phase === "reconnecting" ? state.attempt : null,
        hops: [],
        steps: [text.step],
        facts: [],
        moreInfoUrl: null,
      }
    : null;
}
