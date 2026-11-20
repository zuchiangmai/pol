// @vitest-environment happy-dom
// A status that changes nothing leaves the page alone (status.ts). sync/status comes many times a second
// while the city is live; writing the same values again made the browser restyle the page each time, and the
// tooltip of the workshop's picture in the bar, under the pointer, kept hiding and showing.

import type { SyncStatus } from "@pol/device";
import type { Context } from "cordis";
import { expect, test } from "vitest";
import { mountCityStatus } from "../src/status.ts";

const UP: SyncStatus = {
  link: "up",
  live: true,
  syncing: false,
  syncedAt: 1,
  first: undefined,
  held: undefined,
  pending: 0,
  refused: [],
  cut: [],
};

function fake(): { ctx: Context; emit(status: SyncStatus): void } {
  let status = UP;
  const handlers: Array<() => void> = [];
  const ctx = {
    get: (name: string) => (name === "sync" ? { status: () => status } : undefined),
    on: (_event: string, fn: () => void) => handlers.push(fn),
    // What the status holds open (its click guard) is an effect of the plugin that mounts it.
    effect: (start: () => () => void) => start(),
  } as unknown as Context;
  return {
    ctx,
    emit(next) {
      status = next;
      for (const fn of handlers) fn();
    },
  };
}

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test("the same status again writes nothing to the page", async () => {
  const { ctx, emit } = fake();
  const status = mountCityStatus(ctx, { name: () => "城", sigil: () => document.createElement("i") });
  document.body.append(status.word(), status.line());
  emit(UP);

  const changes: MutationRecord[] = [];
  const watch = new MutationObserver((records) => changes.push(...records));
  watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  for (let i = 0; i < 5; i++) emit({ ...UP, syncedAt: 1 + i });
  await settle();
  watch.disconnect();
  expect(changes).toEqual([]);
});

test("a status that does change still shows", () => {
  const { ctx, emit } = fake();
  const status = mountCityStatus(ctx, { name: () => "城", sigil: () => document.createElement("i") });
  const word = status.word();
  const line = status.line();
  document.body.append(word, line);
  emit(UP);
  expect(word.hidden).toBe(true);

  emit({ ...UP, link: "down" });
  expect(document.documentElement.dataset.link).toBe("down");
  expect(word.hidden).toBe(false);
  expect(word.className).toBe("city-word quiet");
  expect(line.hidden).toBe(false);

  emit(UP);
  expect(word.hidden).toBe(true);
  expect(line.hidden).toBe(true);
});

test("while only the person can register the identity again, the word says so and a press on it, or on a button that needs the city's answer, asks them", () => {
  const { ctx, emit } = fake();
  let asked = 0;
  const get = ctx.get.bind(ctx) as (name: string) => unknown;
  (ctx as { get: unknown }).get = (name: string) => (name === "registration" ? { need: () => asked++ } : get(name));
  const status = mountCityStatus(ctx, { name: () => "城", sigil: () => document.createElement("i") });
  const word = status.word();
  // The bar's button opens the city's sheet; the word sits in it. A button that needs the city's answer is marked net.
  const bar = document.createElement("button");
  let opened = 0;
  bar.onclick = () => opened++;
  bar.append(word);
  const join = document.createElement("button");
  join.className = "net";
  let joined = 0;
  join.onclick = () => joined++;
  document.body.append(bar, join);

  emit({ ...UP, held: "unregistered", pending: 2 });
  expect(document.documentElement.dataset.held).toBe("unregistered");
  expect(word.hidden).toBe(false);
  expect(word.className).toBe("city-word bad");
  expect(word.textContent).toBe("身份未注册");

  word.click();
  expect([asked, opened]).toEqual([1, 0]);
  join.click();
  expect([asked, joined]).toEqual([2, 0]);
  // The rest of the bar's button still opens the city's sheet.
  bar.click();
  expect([asked, opened]).toEqual([2, 1]);

  // Registered again: the word goes, the mark on the page goes, and presses are the buttons' own.
  emit(UP);
  expect(document.documentElement.dataset.held).toBeUndefined();
  expect(word.hidden).toBe(true);
  join.click();
  expect([asked, joined]).toEqual([2, 1]);
});
