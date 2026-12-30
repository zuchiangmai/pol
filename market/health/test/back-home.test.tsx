// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Topic } from "../src/client/db/ops.ts";
import { flush, openApp } from "./open-app.tsx";

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await applyLanguages(["en"]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const never = () => new Promise<never>(() => {});
const waits = (box: HTMLElement) => box.textContent?.includes("Decrypting your data") ?? false;

test("going back to the dashboard shows it at once, even when the browser's storage has stopped answering", async () => {
  const { box, deps, show } = await openApp("", () => {});
  await flush(100);
  expect(waits(box)).toBe(false);
  for (const page of ["seca", "dynamo", "fd", "bike"]) {
    deps.profile.get = never;
    await show(page);
    await show("");
    expect(waits(box)).toBe(false);
    expect(box.querySelector(".h-board-top")).not.toBeNull();
  }
});

test("the first dashboard doesn't wait for a profile that never arrives", async () => {
  const { box } = await openApp("", (d) => {
    d.profile.get = never;
  });
  expect(waits(box)).toBe(true);
  await flush(3_100);
  await flush(100);
  expect(waits(box)).toBe(false);
});

test("new data arriving again and again doesn't put off the first dashboard", async () => {
  let changed = (_: ReadonlySet<Topic>) => {};
  const { box } = await openApp("", (d) => {
    d.profile.get = never;
    d.db = {
      ...d.db,
      onChanged: (fn) => {
        changed = fn;
        return () => {};
      },
    };
  });
  for (let i = 0; i < 4; i++) {
    changed(new Set(["data"]));
    await flush(1_000);
  }
  await flush(100);
  expect(waits(box)).toBe(false);
});
