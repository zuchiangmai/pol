// The wait at the address of one of V0.2's apps that is not on this device
// (src/missing.ts appWait): which apps are here is known on the device, so an
// app that will not come by itself is missing at once, unless it is a city
// default that may still arrive, which is waited for APP_WAIT_MS from the move
// to the address. The wait follows the apps: one that arrives is here. (Once
// the person installs it from the workshop, the workshop goes back to the
// address they came for: packages/ui pages-workshop.test.ts.)

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit/source";
import type { PanelInfo } from "@pol/ui-layout";
import { V02_DEFAULTS } from "@pol/ui-layout/addresses";
import { afterEach, expect, test, vi } from "vitest";
import { APP_WAIT_MS, type AppHere, appWait } from "../src/missing.ts";

afterEach(() => {
  vi.useRealTimers();
});

type At = Pick<PanelInfo, "missing" | "move">;

/** Where the page is and the apps on the device, as the wait asks for them. */
function rig(installed: AppHere[], waitMs?: number) {
  const at = cell<At>({ missing: null, move: 0 });
  const listeners = new Set<() => void>();
  const wait = appWait({
    at,
    apps: () => installed,
    onApps: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    ...(waitMs === undefined ? {} : { waitMs }),
  });
  const go = (name: string | undefined, move = at.getSnapshot().move + 1): void =>
    at.set({ missing: name === undefined ? null : { kind: "app", name, title: name }, move });
  const install = (name: string): void => {
    installed.push({ name });
    for (const fn of [...listeners]) fn();
  };
  return { wait, go, install, listeners };
}

test("an app that will not come by itself is missing at once; installed afterwards, it is here", () => {
  vi.useFakeTimers();
  const { wait, go, install } = rig([]);
  go("podcast");
  expect(wait.source.getSnapshot()).toEqual({ name: "podcast", installed: false, coming: false, waited: false });
  // Installed afterwards (a default arriving late, or from the workshop): the layout draws it in the page's place.
  const told = vi.fn();
  wait.source.subscribe(told);
  install("podcast");
  expect(told).toHaveBeenCalledTimes(1);
  expect(wait.source.getSnapshot()).toMatchObject({ name: "podcast", installed: true });
});

test("a city default on a device that has taken no defaults yet is waited for, then is said to be missing", () => {
  vi.useFakeTimers();
  const { wait, go } = rig([], 1_000);
  go("events");
  expect(wait.source.getSnapshot()).toEqual({ name: "events", installed: false, coming: true, waited: false });
  vi.advanceTimersByTime(999);
  expect(wait.source.getSnapshot().waited).toBe(false);
  vi.advanceTimersByTime(1);
  expect(wait.source.getSnapshot()).toMatchObject({ coming: true, waited: true });
});

test("it waits APP_WAIT_MS, afresh at each move to the address; once the city's defaults have come, a default will not come", () => {
  vi.useFakeTimers();
  const { wait, go } = rig([]);
  go("events");
  vi.advanceTimersByTime(APP_WAIT_MS - 1);
  go("events");
  vi.advanceTimersByTime(APP_WAIT_MS - 1);
  expect(wait.source.getSnapshot().waited).toBe(false);
  vi.advanceTimersByTime(1);
  expect(wait.source.getSnapshot().waited).toBe(true);

  const taken = rig([{ name: "archive", byDefault: true }]);
  taken.go("events");
  expect(taken.wait.source.getSnapshot()).toMatchObject({ name: "events", coming: false });
});

test("away from the address there is no wait; what it holds open is let go once it stops", () => {
  vi.useFakeTimers();
  const { wait, go, listeners } = rig([]);
  go("events");
  const first = wait.source.getSnapshot();
  // The same move read again changes nothing: the snapshot is the same reference.
  go("events", 1);
  expect(wait.source.getSnapshot()).toBe(first);
  go(undefined);
  expect(wait.source.getSnapshot()).toEqual({ name: undefined, installed: false, coming: false, waited: false });
  go("events");
  wait.stop();
  expect(listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("the shell's list of V0.2's default apps is the market's", () => {
  const market = join(import.meta.dirname, "../../../../market");
  const defaults = readdirSync(market, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => {
      try {
        const pkg = JSON.parse(readFileSync(join(market, d.name, "package.json"), "utf8")) as { pol?: { default?: boolean } };
        return pkg.pol?.default === true ? [d.name] : [];
      } catch {
        return [];
      }
    });
  expect([...V02_DEFAULTS].sort()).toEqual(defaults.sort());
});
