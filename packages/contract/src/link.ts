export type NextStep = "wait" | "again" | "you" | "no" | "bug";

const STEPS: Readonly<Record<string, NextStep>> = {
  busy: "wait",
  offline: "wait",
  timeout: "wait",
  stale: "again",
  full: "you",
  big: "you",
  auth: "you",
  unregistered: "you",
  registering: "wait",
  bad: "no",
  deny: "no",
  closed: "no",
  none: "no",
  conflict: "no",
  broken: "bug",
};

/** What happens next after a failure with this word. "Software treats a word it does not know as deny." */
export function stepOf(word: string): NextStep {
  return (Object.hasOwn(STEPS, word) ? STEPS[word] : undefined) ?? "no";
}
