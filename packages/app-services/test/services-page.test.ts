// 「服务」 in the shipped device profile, booted through the loader with the
// device's module table: its page lists the service table and the variables,
// choosing a source and importing a .env go to the kernel.

import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules, type Source, type View, type ViewElement } from "@pol/device";
import { afterEach, beforeEach, expect, test } from "vitest";

let app: App;

// No host in this test: the host row is off.
const offline: Layer = { source: "test", patches: [{ op: "disabled", id: "host", disabled: true }] };

beforeEach(async () => {
  app = await boot(profiles.device, [offline], { modules: { ...deviceModules, "@pol/app-services": () => import("../src/index.ts") } });
});

afterEach(async () => {
  await app.dispose();
});

/** The clickable elements in a view, by their class or their text. */
function clicks(view: View, found = new Map<string, () => void>()): Map<string, () => void> {
  if (Array.isArray(view)) for (const child of view as readonly View[]) clicks(child, found);
  else if (view !== null && typeof view === "object") {
    const element = view as ViewElement;
    if (element.props.onClick) {
      const text = element.children.filter((c) => typeof c === "string").join("");
      found.set(element.props.class === "select" ? "select" : text, element.props.onClick);
    }
    for (const child of element.children) clicks(child, found);
  }
  return found;
}

/** The first textarea in a view. */
function textarea(view: View): ViewElement | undefined {
  if (Array.isArray(view)) {
    for (const child of view as readonly View[]) {
      const found = textarea(child);
      if (found) return found;
    }
  } else if (view !== null && typeof view === "object") {
    const element = view as ViewElement;
    if (element.tag === "textarea") return element;
    return textarea(element.children);
  }
  return undefined;
}

function page(): View {
  const drawn = app.ctx.get("slots")?.draw("settings.pages") ?? [];
  expect(drawn.map((d) => d.plugin)).toEqual(["app-services"]);
  return drawn[0]?.view;
}

function source(id: string, kind: Source["kind"]): Source {
  return { id, kind, label: id, bridge: { name: "llm", spec: undefined as never, description: undefined, call: async () => ({}) } };
}

test("the 服务 table shows each service's source, and its select moves to the next one", async () => {
  const services = app.ctx.get("services");
  await app.ctx.plugin({
    name: "offers",
    inject: ["services"],
    apply(ctx) {
      ctx.services.offer("llm", source("city", "city"));
      ctx.services.offer("llm", source("ollama", "local"));
    },
  });
  await services?.settled();
  expect(JSON.stringify(page())).toContain('"city"');

  clicks(page()).get("select")?.();
  await services?.settled();
  expect(services?.list()[0]).toMatchObject({ chosen: "ollama", active: "ollama" });
  expect(JSON.stringify(page())).toContain('"ollama"');
});

test("导入 .env opens a box; what is pasted becomes secrets that go nowhere", () => {
  clicks(page()).get("导入 .env")?.();
  textarea(page())?.props.onInput?.("GITHUB_TOKEN=ghp_x\nMODEL=llama3.2");
  clicks(page()).get("导入")?.();
  const variables = app.ctx.get("env")?.list() ?? [];
  expect(variables.map((x) => [x.name, x.secret, x.hosts])).toEqual([
    ["GITHUB_TOKEN", true, []],
    ["MODEL", true, []],
  ]);
  expect(JSON.stringify(page())).toContain("导入了 2 个变量");
  expect(JSON.stringify(page())).toContain("不发往任何网址");
});
