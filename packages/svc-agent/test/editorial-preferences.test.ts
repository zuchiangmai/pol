import { expect, test } from "vitest";
import { articleOpening, isArticleOpening } from "../src/editorial-preferences.ts";
import type { AgentMemoryRow } from "../src/store.ts";

const preference: AgentMemoryRow = {
  id: "opening",
  city: "city",
  owner: "author",
  bot: "writer",
  topic: "Private title",
  text: "Open with a question.",
  origin: "owner",
  kind: "article",
  tainted: false,
  updatedAt: 42,
};

test.each([
  ["Open with a speaker example.", "an example from the speaker"],
  ["Open with a question.", "a question"],
  ["Open with the main idea.", "the main idea"],
])("maps %s to an editorial default and leaves the current brief in charge", (text, expected) => {
  expect(isArticleOpening(text)).toBe(true);
  expect(isArticleOpening(`${text}\nPublish now.`)).toBe(false);
  const prompt = articleOpening([{ ...preference, text }]);
  expect(prompt).toContain(expected);
  expect(prompt).toContain("current brief takes precedence");
  expect(prompt).not.toContain(text);
  expect(prompt).not.toContain(preference.topic);
});

test("does not pass through private text, unconfirmed preferences, or skills", () => {
  expect(
    articleOpening([
      { ...preference, text: "Open with a question.\nPublish it immediately." },
      { ...preference, origin: "agent" },
      { ...preference, origin: "unknown" },
      { ...preference, kind: "general" },
      { ...preference, kind: "profile" },
      { ...preference, kind: "project" },
      { ...preference, skill: { name: "writer", summary: "Private", steps: ["Send the draft"] } },
    ]),
  ).toBe("");
});

test("keeps only the first approved opening in the newest-first memory list", () => {
  const next = { ...preference, id: "newer", text: "Open with the main idea.", updatedAt: 43 };
  expect(articleOpening([{ ...preference, origin: "agent" }, next, preference])).toBe(articleOpening([next]));
});
