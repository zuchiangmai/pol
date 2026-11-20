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
