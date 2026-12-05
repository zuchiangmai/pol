import { cell } from "@pol/app-kit/source";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import type { WidgetOffer, WidgetOption } from "../src/model.ts";
import { choicesOf } from "../src/offers.ts";

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
});

test("the options of the widgets that may be set are read again when the widgets change and when one's app has others, and no longer once the desktop goes", async () => {
  root = new Context();
  const topics = cell<readonly WidgetOption[]>([{ value: "all", label: "全城" }]);
  const plain: WidgetOffer = { id: "events/today", app: "events", name: "今天", order: 0, shape: "small", what: () => "" };
  const set: WidgetOffer = { ...plain, id: "archive/latest", app: "archive", choose: { question: () => "放哪个专题", options: topics } };
  const offers = cell<readonly WidgetOffer[]>([plain]);
  const choices = choicesOf(root, offers);
  expect(choices.getSnapshot()).toEqual({});

  offers.set([plain, set]);
  expect(choices.getSnapshot()).toEqual({ "archive/latest": [{ value: "all", label: "全城" }] });
  const was = choices.getSnapshot();
  offers.set([set, plain]);
  expect(choices.getSnapshot()).toBe(was);

  topics.set([...topics.getSnapshot(), { value: "topic-1", label: "共享厨房", note: "3 件" }]);
  expect(choices.getSnapshot()["archive/latest"]?.map((one) => one.value)).toEqual(["all", "topic-1"]);

  await root.fiber.dispose();
  topics.set([]);
  expect(choices.getSnapshot()["archive/latest"]).toHaveLength(2);
});
