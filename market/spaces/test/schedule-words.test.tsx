import type { CityHold, CitySpace } from "@pol/app-kit";
import { applyLanguages, appWords } from "@pol/locale/words";
import { SpaceSchedulePanel } from "@pol/ui-kit/space-schedule";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

const DAY = Date.UTC(2026, 11, 4, 3);
const HOUR = 3_600_000;
const SPACE: CitySpace = {
  id: "sp-hall",
  name: "Hall",
  place: "",
  kind: "room",
  cap: 20,
  hours: "",
  rule: "direct",
  about: "",
  order: 0,
  by: "did:zu:coord",
  at: 0,
  pending: false,
};
const HOLD: CityHold = {
  id: "did:zu:ada~h1",
  key: "h1",
  space: SPACE.id,
  start: DAY + HOUR,
  end: DAY + 2 * HOUR,
  tz: "UTC",
  title: "Reading",
  by: "did:zu:ada",
  at: 0,
  standing: "ok",
  why: "",
  reviewBy: "",
  reviewAt: 0,
  from: "",
  ref: "",
  eventHold: false,
  pending: false,
};

test("the schedule Spaces draws says a taken time in the shared panel's words, not Spaces' own word for a booking", async () => {
  await applyLanguages(["zh-Hans"]);
  const html = renderToStaticMarkup(
    createElement(SpaceSchedulePanel, { t: appWords("spaces"), space: SPACE, holds: [HOLD], startMs: DAY, tz: "UTC" }),
  );
  expect(html).toContain("已占用");
  expect(html).not.toContain("已预订");
});
