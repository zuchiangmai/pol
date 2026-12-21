import { expect, test } from "vitest";
import { readQuestionSteps } from "../src/agent-ui.ts";

test("a question group contains only distinct single-line prompts and short choices", () => {
  const first = { prompt: " When? ", options: ["Sat", " Sun "] };
  const second = { prompt: "Where?", options: ["Park", "Hall"] };
  const input = { prompt: "Reading club", steps: [first, second] };
  expect(readQuestionSteps(input)).toEqual([{ prompt: "When?", options: ["Sat", "Sun"] }, second]);
  for (const patch of [
    { steps: [first] },
    { steps: [first, first] },
    { options: ["Yes"] },
    { waitForFiles: ["notes.txt"] },
    { waitForApps: ["events"] },
    { answer: "Yes" },
    { steps: [first, { ...second, action: "book" }] },
    { steps: [first, { ...second, options: ["A", "A "] }] },
    { steps: [first, { ...second, prompt: "Where?\nWhen?" }] },
  ])
    expect(readQuestionSteps({ ...input, ...patch })).toBeUndefined();
});
