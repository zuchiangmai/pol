// How the page tells the way to the city, held steady (steady.ts): a change is said only once it has held, so a
// network that comes and goes does not make the page say 离线, take it back and say it again.

import { expect, test } from "vitest";
import { DROP, HOLD, steady } from "../src/steady.ts";

test("a page opened with no way to the city says so at once; one opened with a way says nothing", () => {
  expect(steady("down").read("down", 0)).toBe("down");
  expect(steady("up").read("up", 0)).toBe("up");
});

test("a way that goes is said once it has been gone a moment; a blink says nothing", () => {
  const way = steady("up");
  expect(way.read("down", 1000)).toBe("up");
  expect(way.due).toBe(1000 + DROP);
  expect(way.read("up", 1800)).toBe("up");
  expect(way.due).toBeUndefined();
  expect(way.read("down", 5000)).toBe("up");
  expect(way.read("down", 5000 + DROP)).toBe("down");
  expect(way.due).toBeUndefined();
});

test("failed requests the link has not given up on yet are not a way gone", () => {
  const way = steady("up");
  expect(way.read("retrying", 0)).toBe("up");
  expect(way.read("retrying", 60_000)).toBe("up");
  expect(way.due).toBeUndefined();
});

test("a way that comes back is 正在连接… until it has stayed; then nothing is said", () => {
  const way = steady("down");
  expect(way.read("up", 10_000)).toBe("back");
  expect(way.due).toBe(10_000 + HOLD);
  expect(way.read("up", 10_000 + HOLD - 1)).toBe("back");
  expect(way.read("up", 10_000 + HOLD)).toBe("up");
  expect(way.due).toBeUndefined();
});

test("a way that comes and goes is said 离线 and 正在连接…, never that the city was back", () => {
  const way = steady("down");
  const said: string[] = [];
  // Up for a second, down for two, again and again: a weak signal.
  for (let t = 0; t < 30_000; t += 3000) {
    said.push(way.read("up", t), way.read("up", t + 1000), way.read("down", t + 1000), way.read("down", t + 2999));
  }
  expect(new Set(said)).toEqual(new Set(["back", "down"]));
  // It stays: believed once it has held.
  expect(way.read("up", 30_000)).toBe("back");
  expect(way.read("up", 30_000 + HOLD)).toBe("up");
});

test("failing again while not yet believed is 正在连接… still, until the link gives up", () => {
  const way = steady("down");
  expect(way.read("up", 0)).toBe("back");
  expect(way.read("retrying", 1000)).toBe("back");
  expect(way.due).toBeUndefined();
  expect(way.read("up", 2000)).toBe("back");
  expect(way.due).toBe(2000 + HOLD);
  expect(way.read("down", 2500)).toBe("down");
});
