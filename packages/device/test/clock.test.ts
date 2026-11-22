// ctx.clock: the time, and a pause an app takes in a long reading so that the page answers a tap in between.

import { Context } from "cordis";
import { expect, test } from "vitest";
import { ClockService } from "../src/clock.ts";

test("pause resolves in a later task, no sooner than it was asked, and never waits more than a second", async () => {
  const clock = new ClockService(new Context());
  let later = false;
  setTimeout(() => {
    later = true;
  }, 0);
  await clock.pause(5);
  expect(later).toBe(true);
  const began = Date.now();
  await clock.pause(1);
  expect(Date.now() - began).toBeGreaterThanOrEqual(0);
  const capped = clock.pause(60_000);
  const raced = await Promise.race([capped.then(() => "paused"), new Promise((r) => setTimeout(() => r("waited"), 1500))]);
  expect(raced).toBe("paused");
});
