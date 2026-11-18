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

/** The buttons in a view, by their text. */
function buttons(view: View, found = new Map<string, () => void>()): Map<string, () => void> {
  if (Array.isArray(view)) for (const child of view as readonly View[]) buttons(child, found);
  else if (view !== null && typeof view === "object") {
    const element = view as ViewElement;
    if (element.tag === "button" && element.props.onClick) found.set(element.children.join(""), element.props.onClick);
    for (const child of element.children) buttons(child, found);
  }
  return found;
}

function page(): View {
  const drawn = app.ctx.get("slots")?.draw("settings.pages") ?? [];
  expect(drawn.map((d) => d.plugin)).toEqual(["app-services"]);
  return drawn[0]?.view;
}

function source(id: string, kind: Source["kind"]): Source {
  return { id, kind, label: id, bridge: { name: "llm", spec: undefined as never, description: undefined, call: async () => ({}) } };
}

test("the page lists each service's sources, and a button chooses one", async () => {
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
  expect(JSON.stringify(page())).toContain("正用 city");

  buttons(page()).get("ollama")?.();
  await services?.settled();
  expect(services?.list()[0]).toMatchObject({ chosen: "ollama", active: "ollama" });
  expect(JSON.stringify(page())).toContain("正用 ollama");
});

test("a pasted .env is imported as secrets that go nowhere", () => {
  const textarea = (page() as ViewElement).children.find(
    (c) => typeof c === "object" && c !== null && (c as ViewElement).tag === "textarea",
  ) as ViewElement;
  textarea.props.onInput?.("GITHUB_TOKEN=ghp_x\nMODEL=llama3.2");
  buttons(page()).get("导入")?.();
  expect(
    app.ctx
      .get("env")
      ?.list()
      .map((x) => [x.name, x.secret, x.hosts]),
  ).toEqual([
    ["GITHUB_TOKEN", true, []],
    ["MODEL", true, []],
  ]);
  expect(JSON.stringify(page())).toContain("导入了 2 个变量");
});
