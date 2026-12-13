// @vitest-environment happy-dom

import type { AppStatus, AppsService } from "@pol/apps";
import { v } from "@pol/contract/view";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { APP_PAGE, MISSING_PAGE } from "@pol/ui-layout";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

function app(over: Partial<AppStatus> = {}): AppStatus {
  return {
    id: "aaaaaaaaaaaaaaaaaaaaaaaaaa",
    city: "did:zu:city",
    publisher: "did:zu:someone",
    name: "notes",
    title: "笔记",
    version: "0.1.0",
    listing: "",
    code: "",
    grants: {},
    byDefault: false,
    icon: "",
    color: "",
    enabled: true,
    error: undefined,
    waiting: undefined,
    client: false,
    ...over,
  };
}

function roster(apps: AppStatus[]) {
  return {
    name: "test.apps",
    apply(ctx: Context) {
      ctx.provide("apps", { list: () => apps } as Pick<AppsService, "list"> as AppsService);
    },
  };
}

async function up(apps: AppStatus[]) {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService, { open: ["app.page"] });
  await root.use(roster(apps));
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: "did:zu:city", label: "清迈" });
  const row = root.use(client);
  await row;
  return { frame, row, layout: root.layout };
}

test("an app's data tree is its page, under the bar with its name, given where it is and a way to move within itself", async () => {
  const notes = app();
  const { frame, layout } = await up([notes]);
  const moves: string[] = [];
  await root.use({
    name: "notes",
    inject: ["views"],
    apply(ctx: Context) {
      ctx.views.register("app.page", () => "Another plugin");
    },
  });
  await root.use({
    name: `@app/${notes.id}/${notes.name}`,
    inject: ["views"],
    apply: (ctx: Context) => {
      ctx.views.register("app.page", (props) => {
        const go = props.go as (path: string) => void;
        moves.push(String(props.path));
        return v(
          "div",
          { class: "notes-tree" },
          `在 ${String(props.path)}`,
          v("button", { class: "next", onClick: () => go("b c") }, "下一页"),
        );
      });
    },
  });
  layout.go("/notes/a");
  const info = layout.panelInfo.getSnapshot();
  expect(layout.entriesAt(info)).toEqual([
    { key: "notes", sub: "a" },
    { key: APP_PAGE, sub: "/a" },
    { key: MISSING_PAGE, sub: "" },
  ]);
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".kit .notes-tree")?.textContent).toContain("在 a"));
  expect(box.querySelector(".v2bar")).not.toBeNull();
  expect(box.querySelector('.v2bar [title="笔记"]')).not.toBeNull();
  (box.querySelector(".kit .next") as HTMLElement).click();
  expect(location.pathname).toBe(`${layout.appBase(notes)}/b%20c`);
  await vi.waitFor(() => expect(box.querySelector(".kit .notes-tree")?.textContent).toContain("在 b c"));
  expect(moves).toContain("b c");
});

test("an app that did not come up, one whose interface waits for its newer package, one with no page, and no app, each say so", async () => {
  const apps = [app()];
  const { frame, layout } = await up(apps);
  const { box } = frame;
  const said = async (): Promise<string> => {
    await vi.waitFor(() => expect(box.querySelector(".kit")).not.toBeNull());
    return box.querySelector(".kit")?.textContent ?? "";
  };
  layout.go("/notes");
  await vi.waitFor(async () => expect(await said()).toBe("这个应用没有页面。"));

  apps[0] = app({ client: true });
  root.emit("apps/changed");
  await vi.waitFor(() => expect(box.querySelector(".ui-skel")).not.toBeNull());

  apps[0] = app({ client: true, waiting: { version: "0.2.0", listing: "", grants: {}, services: [] } });
  root.emit("apps/changed");
  await vi.waitFor(async () => expect(await said()).toContain("0.2.0 多要了授权，等你同意"));
  (box.querySelector(".kit button.btn.primary") as HTMLElement).click();
  expect(location.pathname).toBe("/workshop/app/aaaaaaaaaaaaaaaaaaaaaaaaaa");

  apps[0] = app({ error: "坏了" });
  root.emit("apps/changed");
  layout.go("/notes");
  await vi.waitFor(async () => expect(await said()).toBe("无法打开：坏了"));

  layout.go("/app/x");
  expect(layout.panelInfo.getSnapshot().activePanelId).toBe(APP_PAGE);
  await vi.waitFor(async () => expect(await said()).toBe("没有装这个应用。"));
});

test("the row's page and its address go with it", async () => {
  const { row, layout } = await up([]);
  layout.go("/app/x");
  expect(layout.titleOf(layout.panelInfo.getSnapshot())).toBe("应用");
  expect(root.slots.entriesOfSlot("main").some((e) => e.options.key === APP_PAGE)).toBe(true);
  await row.dispose();
  expect(layout.pages().some((p) => p.key === APP_PAGE)).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((e) => e.options.key === APP_PAGE)).toBe(false);
  expect(layout.entriesAt(layout.panelInfo.getSnapshot())).toEqual([{ key: MISSING_PAGE, sub: "" }]);
});
