// @vitest-environment happy-dom
//
// The theme row: light or dark as the system says unless <html data-theme>
// says otherwise, a theme/change on each change and only then, and the
// page's sprites in the document for as long as the row is loaded.

import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { ThemeSnapshot } from "../src/index.ts";
import * as theme from "../src/index.ts";

/** The system's colour scheme, as a page's matchMedia reports it, turned by the test. */
function systemScheme(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: dark,
    addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => query);
  return {
    turn(to: boolean): void {
      query.matches = to;
      for (const listener of listeners) listener();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-theme");
  document.body.replaceChildren();
});

async function start(): Promise<{ root: Context; changes: ThemeSnapshot[] }> {
  const root = new Context();
  const changes: ThemeSnapshot[] = [];
  root.on("theme/change", (snapshot) => void changes.push(snapshot));
  await root.plugin(theme);
  return { root, changes };
}

/** MutationObserver tells after the change, in a microtask. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("the page follows the system's scheme, and says so when it turns", async () => {
  const system = systemScheme(false);
  const { root, changes } = await start();
  const first = root.get("theme")?.getTheme();
  expect(first).toMatchObject({ preference: "system", active: { id: "light", colorScheme: "light" } });
  // The same object while nothing changes.
  expect(root.get("theme")?.getTheme()).toBe(first);

  system.turn(true);
  expect(root.get("theme")?.getTheme()).toMatchObject({ preference: "system", active: { id: "dark" } });
  expect(changes).toHaveLength(1);
  expect(changes[0]).toBe(root.get("theme")?.getTheme());
  await root.fiber.dispose();
});

test("<html data-theme> wins over the system, and leaving it off goes back to the system", async () => {
  systemScheme(true);
  const { root, changes } = await start();
  expect(root.get("theme")?.getTheme().active.id).toBe("dark");

  document.documentElement.setAttribute("data-theme", "light");
  await settled();
  expect(root.get("theme")?.getTheme()).toMatchObject({ preference: "light", active: { id: "light" } });

  document.documentElement.setAttribute("data-theme", "something else");
  await settled();
  expect(root.get("theme")?.getTheme()).toMatchObject({ preference: "system", active: { id: "dark" } });
  expect(changes.map((c) => c.active.id)).toEqual(["light", "dark"]);
  expect(changes.map((c) => c.revision)).toEqual([1, 2]);
  await root.fiber.dispose();
});

test("the icons and the pictures are in the page while the row is loaded, and the pictures' colours with them", async () => {
  systemScheme(false);
  document.body.append(Object.assign(document.createElement("main"), { id: "app" }));
  const { root } = await start();
  // First in the body, the pictures before the icons, as the shell put them.
  const [pictures, icons] = [...document.body.children];
  expect(pictures?.querySelector("symbol#p-heroes")).not.toBeNull();
  expect(icons?.querySelector("symbol#i-left")).not.toBeNull();
  expect(document.body.lastElementChild?.id).toBe("app");
  expect(pictures?.namespaceURI).toBe("http://www.w3.org/2000/svg");
  expect([...document.head.querySelectorAll("style")].some((s) => s.textContent?.includes(".p-heroes{--c:"))).toBe(true);

  await root.fiber.dispose();
  expect(document.querySelector("symbol#p-heroes")).toBeNull();
  expect(document.querySelector("symbol#i-left")).toBeNull();
  expect([...document.head.querySelectorAll("style")].some((s) => s.textContent?.includes(".p-heroes{--c:"))).toBe(false);
  expect(document.body.children).toHaveLength(1);
});
