import { applyLanguages } from "@pol/locale/words";
import { beforeAll, expect, test } from "vitest";
import { tileMarks } from "../src/tiles.ts";

beforeAll(async () => {
  await applyLanguages(["en"]);
});

test("in English a tile's line comes from the app's own words, with the waiting count in it", () => {
  expect(tileMarks("Curate", undefined, { waiting: 3, label: "{n} 场待审核", unread: false }, "curate").note).toBe("3 to review");
  expect(tileMarks("Events", undefined, { waiting: 1, label: "{n} 人待审批", unread: false }, "events").note).toBe("1 sign-up pending");
  expect(tileMarks("Events", undefined, { waiting: 2, label: "{n} 人待审批", unread: false }, "events").note).toBe("2 sign-ups pending");
});
