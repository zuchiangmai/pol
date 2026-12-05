import { applyLanguages } from "@pol/locale/words";
import { beforeAll, expect, test } from "vitest";
import { tileMarks } from "../src/app-look.ts";

beforeAll(async () => {
  await applyLanguages(["en"]);
});

test("in English a tile's line comes from the app's own words, with the waiting count in it", () => {
  expect(tileMarks("Curate", undefined, { waiting: 3, label: "{n} to review", unread: false }, "curate").note).toBe("3 to review");
  expect(
    tileMarks(
      "Events",
      undefined,
      { waiting: 1, label: "{n, plural, one {# sign-up pending} other {# sign-ups pending}}", unread: false },
      "events",
    ).note,
  ).toBe("1 sign-up pending");
  expect(
    tileMarks(
      "Events",
      undefined,
      { waiting: 2, label: "{n, plural, one {# sign-up pending} other {# sign-ups pending}}", unread: false },
      "events",
    ).note,
  ).toBe("2 sign-ups pending");
});
