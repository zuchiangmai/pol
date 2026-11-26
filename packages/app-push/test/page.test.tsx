// @vitest-environment happy-dom
//
// 出品's page, given made-up sources and actions that keep what they were
// asked: what the person types follows into the form at once; a picked file
// is read by the interface plugin and fills in the short name and version;
// the form's button hands the model what was written, and what it throws is
// said under the form; the menu withdraws; the apps that came with pol are
// published with one press; words typed halfway are still there when the
// page is drawn again; and in a closed city the apps are shown with no way to
// publish, change or withdraw one.

import { cell } from "@pol/app-kit";
import { manifestOf } from "@pol/device";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Change, Code, NewApp, Push, PushApp } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { PushPage } = await import("../src/client/page.tsx");
const { pushStore } = await import("../src/client/draft.ts");
const { DOMAINS } = await import("../src/client/face.ts");
const { describe: said } = await import("@pol/locale/perm");

const apps: readonly PushApp[] = data.APPS.map((a) => ({ ...a, pending: false }));
const PUSH: Push = {
  city: data.CITY,
  label: "本城",
  loaded: true,
  resident: true,
  myName: data.MY_NAME,
  apps,
  services: ["llm"],
  error: undefined,
};

const code = (file: string, text: string): Code => ({ file, size: text.length, text, manifest: manifestOf(text) });

interface Asked {
  published: NewApp[];
  released: [string, Change][];
  withdrawn: [string, boolean][];
}

let roots: Root[] = [];
// The sample apps' dates are told from data.NOW ("前天"); the clock stands there, and nothing else is faked.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots) act(() => root.unmount());
  roots = [];
  document.body.replaceChildren();
});

type Store = ReturnType<ReturnType<typeof pushStore>["create"]>;

const HOME: CityNow = { did: data.CITY, name: "测试城", loaded: true, resident: true, roles: [] };

async function draw(
  over: { store?: Store; publish?: (app: NewApp) => Promise<string>; city?: ReturnType<typeof cell<CityNow>> } = {},
): Promise<{ box: HTMLElement; asked: Asked; store: Store }> {
  const store = over.store ?? pushStore().create();
  const asked: Asked = { published: [], released: [], withdrawn: [] };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const words = Object.fromEntries(DOMAINS.map((d) => [d, domain(d)]));
  await act(async () =>
    root.render(
      <PushPage
        {...standardKit({ useMe: hookOf({ did: data.ME }), useCity: hookOf(over.city ?? HOME) })}
        sub=""
        usePush={hookOf(PUSH)}
        useStore={hookOf(store)}
        actions={store.actions}
        words={words as never}
        describe={said}
        host={data.HOST}
        readFile={async (file) => code(file.name, await file.text())}
        publish={
          over.publish ??
          (async (app) => {
            asked.published.push(app);
            return data.MINUTES_APP.id;
          })
        }
        release={async (id, change) => void asked.released.push([id, change])}
        withdraw={async (id, ok) => void asked.withdrawn.push([id, ok])}
        t={domain("pol-push")}
      />,
    ),
  );
  return { box, asked, store };
}

const button = (box: HTMLElement, label: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

async function press(box: HTMLElement, label: string): Promise<void> {
  const target = button(box, label);
  if (!target) throw new Error(`no button ${label}: ${box.textContent}`);
  await act(async () => target.click());
}

async function type(box: HTMLElement, label: string, value: string): Promise<void> {
  const field = [...box.querySelectorAll("label.fld")].find((l) => l.querySelector(".cap")?.textContent === label);
  const input = field?.querySelector("input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pick(box: HTMLElement, name: string, text: string): Promise<void> {
  const input = box.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new File([text], name, { type: "text/javascript" })], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(() => expect(box.querySelector(".file b")?.textContent).toBe(name));
}

test("a picked file fills in the short name and version; the form follows typing, and its button hands the model what was written", async () => {
  const { box, asked } = await draw();
  await press(box, "新应用");
  await pick(box, "minutes2-1.0.0.js", data.MINUTES);
  expect(box.textContent).toContain("网址pol.test/可用");
  expect(button(box, "发布")?.disabled).toBe(true);
  await type(box, "简介", "录音转写");
  expect(box.textContent).toContain("4 / 40");
  await type(box, "名称", "会议纪要");
  expect(box.querySelector("article.card h4")?.textContent).toBe("会议纪要");
  await press(box, "活动");
  expect(button(box, "发布")?.disabled).toBe(false);
  await press(box, "发布");
  await vi.waitFor(() => expect(asked.published).toHaveLength(1));
  expect(asked.published[0]).toMatchObject({
    name: "minutes2",
    version: "1.0.0",
    title: "会议纪要",
    summary: "录音转写",
    category: "活动",
    code: data.MINUTES,
  });
  // Published: the app's own page.
  await vi.waitFor(() => expect(box.querySelector(".hero h3")?.textContent).toBe("会议纪要"));
});

test("what publishing throws is said under the form, and the form stays as it was", async () => {
  const { box } = await draw({
    publish: async () => {
      throw new Error("settings is an address of the page's own");
    },
  });
  await press(box, "新应用");
  await pick(box, "minutes2-1.0.0.js", data.MINUTES);
  await type(box, "名称", "会议纪要");
  await press(box, "发布");
  await vi.waitFor(() => expect(box.querySelector(".err[role=alert]")?.textContent).toBe("settings is an address of the page's own"));
  expect((box.querySelector("label.fld input") as HTMLInputElement).value).toBe("会议纪要");
  // Typing again clears it.
  await type(box, "名称", "纪要");
  expect(box.querySelector(".formfoot")?.previousElementSibling?.className).not.toBe("err");
});

test("a name already used points to 发新版本, which carries the picked file to the new version's form", async () => {
  const { box, asked } = await draw();
  await press(box, "新应用");
  await pick(box, "minutes-1.3.0.js", data.MINUTES_NEXT);
  await type(box, "名称", "会议纪要");
  expect(box.textContent).toContain("你已有同名应用");
  expect(button(box, "发布")?.disabled).toBe(true);
  await press(box, "发新版本");
  expect(box.textContent).toContain("minutes-1.3.0.js");
  expect(box.textContent).toContain("上一版 1.2.0");
  expect(box.textContent).toContain("新增服务 image本城未加载");
  await type(box, "更新说明", "纪要可配图");
  await press(box, "发布 1.3.0");
  await vi.waitFor(() => expect(asked.released).toHaveLength(1));
  expect(asked.released[0]).toEqual([
    data.MINUTES_APP.id,
    expect.objectContaining({ version: "1.3.0", notes: "纪要可配图", code: data.MINUTES_NEXT }),
  ]);
});

test("the details alone are saved at the current version, with no file", async () => {
  const { box, asked } = await draw();
  await press(box, "会议纪要minutes1.2.0前天已发布");
  await press(box, "编辑");
  expect(button(box, "保存")?.disabled).toBe(true);
  expect(box.textContent).not.toContain("更新说明");
  await type(box, "名称", "纪要");
  await press(box, "保存");
  await vi.waitFor(() => expect(asked.released).toHaveLength(1));
  expect(asked.released[0]?.[1]).toMatchObject({ title: "纪要", version: "1.2.0", code: undefined });
});

test("the menu withdraws an app", async () => {
  const { box, asked } = await draw();
  await press(box, "会议纪要minutes1.2.0前天已发布");
  const more = box.querySelector('button[aria-label="更多"]') as HTMLButtonElement;
  await act(async () => {
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll(".ui-menu-item")].find((e) => e.textContent === "撤下") as HTMLElement | undefined;
    expect(found).toBeDefined();
    return found as HTMLElement;
  });
  await act(async () => item.click());
  await vi.waitFor(() => expect(asked.withdrawn).toEqual([[data.MINUTES_APP.id, true]]));
});

test("words typed halfway are there when the page is drawn again", async () => {
  const first = await draw();
  await press(first.box, "新应用");
  await pick(first.box, "minutes2-1.0.0.js", data.MINUTES);
  await type(first.box, "简介", "写了一半");
  for (const root of roots) act(() => root.unmount());
  roots = [];
  const again = await draw({ store: first.store });
  expect(again.box.textContent).toContain("minutes2-1.0.0.js");
  expect((again.box.querySelectorAll("label.fld input")[2] as HTMLInputElement).value).toBe("写了一半");
});

test("in a closed city the apps are shown and nothing writes: no 新应用, no form left open, no 编辑, 发新版本 or 撤下, and one line why; reopened, they are back", async () => {
  const city = cell<CityNow>(HOME);
  const { box, store } = await draw({ city });
  await press(box, "新应用");
  await pick(box, "minutes2-1.0.0.js", data.MINUTES);
  await type(box, "简介", "写了一半");
  await act(async () => city.set({ ...HOME, closed: data.NOW }));
  // The form open when the city closed gives way to the list; what was typed stays in the store.
  expect(box.querySelector("label.fld")).toBeNull();
  expect(button(box, "新应用")).toBeUndefined();
  expect(box.textContent).toContain("会议纪要");
  expect(store.getSnapshot().draft.summary).toBe("写了一半");

  await press(box, "会议纪要minutes1.2.0前天已发布");
  expect(box.querySelector(".hero h3")?.textContent).toBe("会议纪要");
  expect(box.querySelector('button[aria-label="更多"]')).toBeNull();
  expect(button(box, "编辑")).toBeUndefined();
  expect(button(box, "发新版本")).toBeUndefined();
  expect(box.querySelector('.hero a[href^="/workshop/app/"]')).not.toBeNull();
  expect(box.querySelector("p.muted")?.textContent).toBe("这座城已关闭，不能再更改这个应用。");

  await act(async () => city.set(HOME));
  expect(box.querySelector('button[aria-label="更多"]')).not.toBeNull();
  expect(button(box, "编辑")).toBeDefined();
  expect(box.querySelector("p.muted")).toBeNull();
});
