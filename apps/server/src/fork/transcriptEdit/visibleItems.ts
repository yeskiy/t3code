/** Drops turn items hidden by a transcript edit while keeping item order. */
export const forkVisibleTurnItems = <T extends object>(items: ReadonlyArray<T>): ReadonlyArray<T> =>
  items.filter((item) => !("forkTranscriptHidden" in item && item.forkTranscriptHidden === true));
