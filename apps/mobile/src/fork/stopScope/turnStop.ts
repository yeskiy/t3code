/** The question before a Stop of the running turn. Background work has its own Stop. */
export const turnStopMessage = (question: string, backgroundTasks: number) =>
  backgroundTasks > 0 ? `${question} Background work keeps running` : question;
