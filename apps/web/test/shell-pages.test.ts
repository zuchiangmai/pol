// @vitest-environment happy-dom
//
// The address of one of V0.2's apps that is not on this device (shell/pages.ts
// appComing): which apps are here is known on the device, so the page says at
// once that the app is missing, unless it is a city default that may still
// arrive; once the person installs it from the workshop, the shell goes back
// to the address they came for (cameForApp).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { V02_DEFAULTS } from "../src/shell/addresses.ts";
import { appComing, cameForApp, type Kit } from "../src/shell/pages.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  vi.useRealTimers();
});

/** The shell as far as the page asks it: what it shows, where it goes, and the apps on the device. */
function kitWith(installed: string[], coming: boolean) {
  const shown: string[] = [];
  const nodes: Node[] = [];
  const went: string[] = [];
  const listeners = new Set<() => void>();
  let again = 0;
  let stop: (() => void) | undefined;
  const kit: Kit = {
    show: (_token, ...children) => {
      nodes.push(...children);
      shown.push(children.map((c) => c.textContent).join(" "));
    },
    page: (title, ...children) => {
      const el = document.createElement("section");
      el.append(title, ...children);
      return el;
    },
    go: (path) => void went.push(path),
    hold: (fn) => {
      stop = fn;
    },
    onApps: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    has: (name) => installed.includes(name),
    coming: () => coming,
    again: () => {
      again += 1;
    },
  };
  const install = (name: string): void => {
    installed.push(name);
    for (const fn of [...listeners]) fn();
  };
  return { kit, shown, nodes, went, install, again: () => again, stop: () => stop?.() };
}

test("an app that will not come by itself is said to be missing at once, with the way to the workshop", async () => {
  vi.useFakeTimers();
  const { kit, shown, nodes, went, install, again } = kitWith([], false);
  await appComing(kit, "podcast", "播客")(1);
  expect(shown).toEqual([expect.stringContaining("未安装此应用")]);
  expect(shown[0]).not.toContain("正在打开");
  // The button leads to the app's card in the workshop.
  ((nodes[0] as HTMLElement).querySelector("button") as HTMLButtonElement).click();
  expect(went).toEqual([expect.stringMatching(/^\/workshop\/app\/[a-z2-7]{26}$/)]);
  // Installed afterwards (a default arriving late, or from the workshop): the address is drawn again, as the app.
  install("podcast");
  expect(again()).toBeGreaterThan(0);
});

test("a city default on a device that has taken no defaults yet is waited for, then said to be missing", async () => {
  vi.useFakeTimers();
  const { kit, shown } = kitWith([], true);
  await appComing(kit, "events", "活动", 1_000)(1);
  expect(shown).toEqual([expect.stringContaining("正在打开…")]);
  vi.advanceTimersByTime(1_000);
  expect(shown[1]).toContain("未安装此应用");
});

test("the workshop opened from such an address goes back there once that app is installed; from anywhere else it stays", () => {
  const appOf = (address: string): string | undefined => (address.startsWith("/podcast") ? "podcast" : undefined);
  expect(cameForApp("/podcast/s/1", appOf, () => false)).toBe("podcast");
  expect(cameForApp("/podcast", appOf, (name) => name === "podcast")).toBeUndefined();
  expect(cameForApp("/workshop", appOf, () => false)).toBeUndefined();
  expect(cameForApp(undefined, appOf, () => false)).toBeUndefined();
});

test("the shell's list of V0.2's default apps is the market's", () => {
  const market = join(import.meta.dirname, "../../../market");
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
