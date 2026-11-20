// @vitest-environment happy-dom
//
// The React layer as the device runs it: dsh's registry and renderer on
// pol's Cordis. An app's page registered in `main` (as an app rewritten after
// dsh registers its own) is drawn first, and a view that came with pol and was
// not rewritten yet (city.app) when there is none; a new language hands a
// page in `main` a new `t` and leaves it mounted, while an old view is drawn
// afresh. Every component gets the standard kit, each hook following only
// what it reads. A model's tile goes on the app's tile, and all of it goes
// when the app unloads.

import { cell, type Source, type Tile } from "@pol/app-kit";
import type { PlazaApi } from "@pol/app-kit/views/plaza";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { Context, Service } from "cordis";
import { type ReactNode, useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type MainProps, type Place, UiService } from "../src/index.ts";
import * as locale from "../src/locale.ts";
import * as renderer from "../src/renderer.ts";

// The words are V0.2's language packs, picked by the person's languages (v02/lib/i18n.js). These tests read the
// source words, so the person here writes Simplified Chinese; set before the modules that read it are loaded.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};

function place(): Place & { readonly went: string[] } {
  const went: string[] = [];
  return { path: "", went, go: (path) => went.push(`go:${path}`), to: (path) => went.push(`to:${path}`), home: () => went.push("home") };
}

/** What 广场 hands its view (a view not rewritten yet): no city read yet, nothing coming up, nothing presented. */
const PLAZA: PlazaApi = {
  me: "",
  view: () => ({ city: null, soon: [], bands: [], marks: new Map(), mine: false }),
  show: async () => false,
  open: () => () => {},
  watch: () => () => {},
};

/** An app that hands the page `model` under `name` (through the door, as an app in its compartment does). */
const app = (name: string, model: object) =>
  root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show(name, model) }, name));

interface BoardFace {
  readonly hooks: { readonly board: Source<readonly string[]> };
}

/** An interface plugin as an app's ./client is: it injects the app's model and registers its page in `main`. */
function client(name: string, Page: (props: MainProps<BoardFace, "os">) => ReactNode) {
  return {
    name: `${name}-ui`,
    inject: ["slots", `model.${name}`],
    apply(ctx: Context) {
      const model = ctx.get(`model.${name}` as "model.bulletin") as unknown as { sources: { board: Source<readonly string[]> } };
      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: name, locale: "os", inject: (): BoardFace => ({ hooks: model.sources }) }, Page),
      );
    },
  };
}

/** What a component with no face of its own is given: the standard kit, and `t`. */
type KitProps = MainProps<object, "os">;

/** What the components below were drawn with, and how often: each test starts it afresh. */
const seen = { mounted: 0, given: [] as unknown[], drawn: { apps: 0, name: 0 } };
beforeEach(() => {
  seen.mounted = 0;
  seen.given = [];
  seen.drawn = { apps: 0, name: 0 };
});

function BoardPage({ useBoard, sub }: MainProps<BoardFace, "os">): ReactNode {
  return (
    <p id="board" data-sub={sub}>
      {useBoard((b) => b.join(" "))}
    </p>
  );
}

function WordsPage({ t }: MainProps<BoardFace, "os">): ReactNode {
  useEffect(() => void seen.mounted++, []);
  seen.given.push(t);
  return <p id="main">{t("协调者")}</p>;
}

function Apps({ useApps }: KitProps): ReactNode {
  seen.drawn.apps++;
  return <p id="apps">{useApps((apps) => apps.map((a) => a.title).join(","))}</p>;
}

function Who({ useMe, useCity, useLink, useName, go, toast }: KitProps): ReactNode {
  seen.drawn.name++;
  return (
    <>
      <p id="who">
        {useMe((m) => m.did)} {useCity((c) => c.name)} {useLink((l) => l)} {useName("did:zu:ada")} {useName("did:zu:abcdefghijkl")}
      </p>
      <button type="button" id="go" onClick={() => go("/events/abc")} />
      <button type="button" id="say" onClick={() => toast("好了")} />
    </>
  );
}

test("an app's page in main is drawn when the shell shows the app, and goes, with its registration, when the app unloads", async () => {
  const board = cell<readonly string[]>(["周五停水"]);
  let heard = 0;
  root.views.watch(() => heard++);
  const running = app("board", { sources: { board } });
  await running;
  await root.plugin(client("board", BoardPage));
  await settle();
  expect(root.ui.has("board")).toBe(true);
  // The page came after the shell may have drawn the app's address: the shell was asked to draw again.
  expect(heard).toBeGreaterThan(1);
  const at = { ...place(), path: "notes/1" };
  const box = root.ui.surface("board", at) as HTMLElement;
  document.body.append(box);
  await vi.waitFor(() => expect(box.querySelector("#board")?.textContent).toBe("周五停水"));
  expect(box.querySelector("#board")?.getAttribute("data-sub")).toBe("notes/1");
  board.set(["周五停水", "明天集市"]);
  await vi.waitFor(() => expect(box.querySelector("#board")?.textContent).toBe("周五停水 明天集市"));

  await running.dispose();
  await settle();
  expect(root.ui.has("board")).toBe(false);
  expect(box.querySelector("#board")).toBeNull();
  expect(root.slots.entriesOfSlot("main")).toEqual([]);
});

test("a page in main keeps its place across a new language and gets a new t; a view not rewritten yet is drawn afresh", async () => {
  await app("board", { sources: { board: cell([]) } });
  await root.plugin(client("board", WordsPage));
  await settle();
  const box = root.ui.surface("board", place()) as HTMLElement;
  document.body.append(box);
  await vi.waitFor(() => expect(box.querySelector("#main")).not.toBeNull());
  const shown = box.querySelector("#main");
  globalThis.dispatchEvent(new Event("sibian:l10n"));
  await settle();
  expect(seen.mounted).toBe(1);
  expect(box.querySelector("#main")).toBe(shown);
  expect(new Set(seen.given).size).toBeGreaterThan(1);

  // The shell shows an app whose page is a view that came with pol: no entry in main, so city.app's, drawn afresh in new words.
  await app("plaza", PLAZA);
  root.ui.surface("plaza", place());
  await vi.waitFor(() => expect(box.querySelector(".pz-bar")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector("#main")).toBeNull();
  const old = box.querySelector(".pz-bar");
  globalThis.dispatchEvent(new Event("sibian:l10n"));
  await vi.waitFor(() => expect(box.querySelector(".pz-bar")).not.toBe(old));
});

/** Kernel services as the standard kit reads them, with what a test changes. */
class Kernel extends Service {
  me: string | undefined = "did:zu:me";
  label = "测试城";
  state: "up" | "down" = "up";
  named = new Map<string, string>([["did:zu:ada", "阿达"]]);
  installed = [{ id: "a1", name: "board", title: "告示板", publisher: "pol", enabled: true }];
  constructor(ctx: Context) {
    super(ctx, "kernel");
    ctx.provide("keys", { did: () => this.me });
    ctx.provide("city", { now: () => ({ did: "did:zu:city", label: this.label, me: this.me, resident: true, roles: [], loaded: true }) });
    ctx.provide("apps", { list: () => this.installed });
    ctx.provide("link", {
      get state() {
        return kernel.state;
      },
    });
    ctx.provide("names", { of: (did: string) => this.named.get(did) });
    const kernel = this;
  }
}

test("every component gets the standard kit, and each hook follows only what it reads", async () => {
  // The kernel's services first, as on the device: the layer reads them as it starts.
  const kernel = new Context();
  const k = new Kernel(kernel);
  await kernel.plugin(ViewService);
  await kernel.plugin(renderer);
  await kernel.plugin(locale);
  await kernel.plugin(UiService);
  // `go` is ui-layout's (packages/client/ui-layout): here, one that says where it was asked to go.
  const went: string[] = [];
  kernel.slots.provideRoot({ props: { go: (address: string) => void went.push(address) } });
  try {
    const drawn = seen.drawn;
    await kernel.plugin(
      guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("board", { sources: { board: cell([]) } }) }, "board"),
    );
    await kernel.plugin({
      name: "kit-ui",
      inject: ["slots", "model.board"],
      apply(ctx: Context) {
        ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: "board", locale: "os" }, (p: KitProps) => (
            <>
              <Apps {...p} />
              <Who {...p} />
            </>
          )),
        );
      },
    });
    const at = place();
    const box = kernel.ui.surface("board", at) as HTMLElement;
    document.body.append(box);
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toBe("did:zu:me 测试城 up 阿达 …ghijkl"));
    expect(box.querySelector("#apps")?.textContent).toBe("告示板");

    // A name changes: what reads it is drawn again; what reads the apps is not.
    const apps = drawn.apps;
    k.named.set("did:zu:ada", "阿达达");
    kernel.emit("names/changed", "did:zu:ada");
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toContain("阿达达"));
    // The way to the host, the person, the city: each said by its own event.
    k.state = "down";
    kernel.emit("link/state", "down", "up", "");
    k.label = "新城";
    kernel.emit("city/changed");
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toBe("did:zu:me 新城 down 阿达达 …ghijkl"));
    expect(drawn.apps).toBe(apps);
    // A record that arrives, with nothing these read: nothing is drawn again.
    const both = { ...drawn };
    kernel.emit("store/batch", []);
    kernel.emit("apps/changed");
    await settle();
    expect(drawn).toEqual(both);

    (box.querySelector("#go") as HTMLElement).click();
    expect(went).toEqual(["/events/abc"]);
    (box.querySelector("#say") as HTMLElement).click();
    await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("好了"));
  } finally {
    await kernel.fiber.dispose();
  }
});

test("a model's tile goes on its app's tile while the app hands it, and comes off with the app", async () => {
  const tile = cell<Tile>({ waiting: 2, label: "2 场待审核" });
  const running = app("board", { sources: {}, tile });
  await running;
  expect(root.ui.signals().get("board")).toEqual({ waiting: 2, label: "2 场待审核", unread: false });
  let told = 0;
  root.ui.onSignals(() => told++);
  tile.set({ unread: true });
  expect(root.ui.signals().get("board")).toEqual({ waiting: 0, label: "", unread: true });
  expect(told).toBeGreaterThan(0);
  await running.dispose();
  expect(root.ui.signals().has("board")).toBe(false);
});

test("a view that came with pol and was not rewritten yet is drawn in city.app, and goes when its app unloads", async () => {
  const running = app("plaza", PLAZA);
  await running;
  expect(root.ui.has("plaza")).toBe(true);
  const at = place();
  const box = root.ui.surface("plaza", at) as HTMLElement;
  document.body.append(box);
  await vi.waitFor(() => expect(box.querySelector(".pz-bar")).not.toBeNull(), { timeout: 5000 });
  (box.querySelector("[data-home]") as HTMLElement).click();
  expect(at.went).toEqual(["home"]);
  await running.dispose();
  await settle();
  expect(root.ui.has("plaza")).toBe(false);
  expect(box.querySelector(".pz-bar")).toBeNull();
});

test("an app whose view did not come with pol and that registers no page has no place here, and the box is one", async () => {
  await app("other", {});
  expect(root.ui.has("other")).toBe(false);
  expect(root.ui.surface("other", place())).toBeUndefined();
  await app("board", { sources: { board: cell([]) } });
  await root.plugin(client("board", () => <p />));
  await settle();
  expect(root.ui.surface("board", place())).toBe(root.ui.surface("board", place()));
});
