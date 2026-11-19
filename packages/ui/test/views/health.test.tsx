// @vitest-environment happy-dom
//
// 健康's page as the device draws it: V0.2's view, given the shell's os and
// what the app hands over. In an app's built-in browser it asks the person to
// open it in a browser and makes nothing; elsewhere it is wired from the api,
// and with a stand-in database (V0.2's handlers on node:sqlite, in place of
// the worker) its home shows what was entered by hand. Every value is invented.

import type { HealthApi } from "@pol/app-kit/views/health";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { standInOs } from "../../src/testing.ts";
import { HealthApp } from "../../src/views/health/app.tsx";
import { createDbClient } from "../../src/views/health/db/client.ts";
import { createDeps } from "../../src/views/health/deps.ts";
import { views } from "../../src/views/health/index.ts";
import { loopback } from "./health/loopback.ts";

// The tests read V0.2's source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

// React's test helper: updates inside act() are drawn before it returns.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.setConfig({ testTimeout: 30_000 });

const ME = "did:zu:test-person";
const WECHAT = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40";

const roots: Root[] = [];
const agent = navigator.userAgent;
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  Object.defineProperty(navigator, "userAgent", { value: agent, configurable: true });
});

const settle = async (rounds = 3): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

function standInApi() {
  const kept = new Map<string, string>();
  const asked: string[] = [];
  let secret: Uint8Array | undefined;
  const api: HealthApi = {
    me: ME,
    city: () => ({ id: "did:zu:city", name: "测试城" }),
    secret: async () => {
      asked.push("secret");
      secret ??= crypto.getRandomValues(new Uint8Array(32));
      return secret.slice();
    },
    scratch: {
      get: async (k) => kept.get(k),
      set: async (k, json) => {
        if (json === undefined) kept.delete(k);
        else kept.set(k, json);
      },
    },
    former: async () => undefined,
    results: () => [],
    took: async () => {},
    detach: (type) => Promise.reject(new Error(`no ${type}`)),
    load: () => {},
    watch: () => () => {},
  };
  return { api, kept, asked };
}

function mount(node: React.ReactNode): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(node));
  return container;
}

test("in an app's built-in browser the gate asks the person to open it in a browser, and nothing is made", async () => {
  Object.defineProperty(navigator, "userAgent", { value: WECHAT, configurable: true });
  const entry = views.health;
  if (!entry) throw new Error("no health view");
  const Page = await entry.load();
  const { api, kept, asked } = standInApi();
  const page = mount(<Page os={standInOs({ app: "health" })} api={api as never} sub="" renderSlot={(() => null) as never} />);
  await settle();
  expect(page.textContent).toContain("请在浏览器中打开");
  expect(page.textContent).toContain("健康数据只保存在打开它的浏览器里，在这里打开会另存一份");
  expect(page.textContent).toContain("复制链接");
  expect(asked).toEqual([]);
  expect(kept.size).toBe(0);
});

test("with a stand-in database, home shows an entry made by hand, and 身份码 makes the person's code from the api", async () => {
  const { api, kept, asked } = standInApi();
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (path: string) => void went.push(path), toast: () => {} };
  const nowhere = { keys: async () => [], current: async () => null, scratch: async () => undefined };
  const deps = await createDeps(shell, api, nowhere);
  // The database is V0.2's handlers on node:sqlite instead of the worker, opened with what the wiring gives it.
  const inits: { uid: string; hexkey: string }[] = [];
  deps.db = createDbClient({
    os: deps.os,
    spawn: () => {
      const { w } = loopback();
      const post = w.postMessage.bind(w);
      w.postMessage = (m, t) => {
        const init = (m as { init?: { uid: string; hexkey: string } }).init;
        if (init) inits.push(init);
        post(m, t);
      };
      return w;
    },
    storage: {},
    hold: () => () => {},
  });
  await deps.db.open();
  expect(inits[0]?.uid).toBe(ME);
  expect(kept.has("dbkey")).toBe(true);
  await deps.db.rpc.enterManual({ entries: [{ metric: "loinc:29463-7", value: 111, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }] });

  const home = mount(<HealthApp os={deps.os} sub="" deps={deps} />);
  await settle(5);
  expect(home.textContent).toContain("体重");
  expect(home.textContent).toContain("111 kg体重手动");

  // 身份码: a key made on this device and sealed with the health space's secret; the code is V0.2's SBH1.
  const id = mount(<HealthApp os={deps.os} sub="id" deps={deps} />);
  await settle(8);
  expect(id.textContent).toContain("已就绪，可出示给服务人员");
  expect(id.querySelector(".h-qr svg")).not.toBeNull();
  expect(asked).toContain("secret");
  expect(kept.has("x25519")).toBe(true);
});

async function openDeps() {
  const { api } = standInApi();
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (path: string) => void went.push(path), toast: () => {} };
  const nowhere = { keys: async () => [], current: async () => null, scratch: async () => undefined };
  const deps = await createDeps(shell, api, nowhere);
  deps.db = createDbClient({ os: deps.os, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  return { deps, went };
}

test("记录 and 更多 are tab pages: no back button at the top, the tab bar is there; 更多 lists 隐私说明 above 开源许可", async () => {
  const { deps, went } = await openDeps();
  for (const sub of ["add", "more"]) {
    const page = mount(<HealthApp os={deps.os} sub={sub} deps={deps} />);
    await settle(5);
    expect(page.querySelector(".h-top .h-back")).toBeNull();
    expect(page.querySelector(".h-tabs")).not.toBeNull();
  }
  const more = mount(<HealthApp os={deps.os} sub="more" deps={deps} />);
  await settle(5);
  const about = more.querySelector('[aria-labelledby="h-more-about"]');
  if (!about) throw new Error("no 关于 group");
  const rows = [...about.querySelectorAll("button")].map((b) => b.textContent ?? "");
  expect(rows[0]).toMatch(/^隐私说明/);
  expect(rows[1]).toMatch(/^开源许可/);
  act(() => (about.querySelector("button") as HTMLButtonElement).click());
  expect(went).toContain("health/privacy");
});

test("更多 names no source that is not offered; 身份码 says how to move to a new phone in the person's words", async () => {
  const { deps } = await openDeps();
  const more = mount(<HealthApp os={deps.os} sub="more" deps={deps} />);
  await settle(5);
  expect(more.textContent).toContain("数据来源");
  expect(more.textContent).not.toContain("Health Connect");
  expect(more.textContent).not.toContain("暂未开放");
  // pol's host has no lab service, WHOOP relay or model files (lib/net.ts): no row asks for them.
  expect(deps.offers).toEqual({ lab: false, whoop: false, models: false });
  const sources = [...(more.querySelector('[aria-labelledby="h-more-src"]')?.querySelectorAll(".h-rowbtn-l") ?? [])].map((l) => l.textContent);
  expect(sources).toEqual(["Apple 健康"]);

  const id = mount(<HealthApp os={deps.os} sub="id" deps={deps} />);
  await settle(8);
  expect(id.textContent).toContain("「连接新设备」，让新手机登录你的身份");
  expect(id.textContent).not.toContain("ZU");
});

test("what needs a service the host does not offer is not shown: lab-report photos, WHOOP, the device codes", async () => {
  const { deps } = await openDeps();
  // 记录: no lab-report card, and the search says 编号 for a measure's number.
  const add = mount(<HealthApp os={deps.os} sub="add" deps={deps} />);
  await settle(5);
  expect(add.textContent).not.toContain("化验单拍照");
  expect(add.textContent).not.toContain("或手动填写");
  expect(add.querySelector(".h-find input")?.getAttribute("placeholder")).toBe("搜索指标名称或编号");
  // 隐私说明 says nothing of what is not offered.
  const privacy = mount(<HealthApp os={deps.os} sub="privacy" deps={deps} />);
  await settle(5);
  expect(privacy.textContent).not.toContain("化验单识别");
  expect(privacy.textContent).not.toContain("WHOOP");
  // A device's code opened from the camera: the device takes no one, and nothing is asked of the lab.
  const device = mount(<HealthApp os={deps.os} sub="d/seca-01" deps={deps} />);
  await settle(5);
  expect(device.textContent).toContain("此设备暂不开放自助");
  expect(device.textContent).not.toContain("正在获取短码");

  // Where the host offers them, each has its place again.
  deps.offers = { lab: true, whoop: true, models: true };
  const more = mount(<HealthApp os={deps.os} sub="more" deps={deps} />);
  await settle(5);
  const sources = [...(more.querySelector('[aria-labelledby="h-more-src"]')?.querySelectorAll(".h-rowbtn-l") ?? [])].map((l) => l.textContent);
  expect(sources).toEqual(["WHOOP", "Apple 健康", "化验单拍照", "检测室"]);
  const offered = mount(<HealthApp os={deps.os} sub="add" deps={deps} />);
  await settle(5);
  expect(offered.textContent).toContain("化验单拍照");
});

test("a value entered by hand opens from the board, and is changed or deleted; another source's value does not open", async () => {
  const { deps } = await openDeps();
  await deps.db.rpc.enterManual({ entries: [{ metric: "loinc:29463-7", value: 111, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }] });
  await deps.db.rpc.importWhoop({ userId: "w-1", rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 18, 3), tz_min: 480, value: 61 }] });
  const home = mount(<HealthApp os={deps.os} sub="" deps={deps} />);
  await settle(5);
  const opens = () => [...home.querySelectorAll(".h-open")];
  // Only the weight entered by hand is a button; the heart rate WHOOP sent is not.
  expect(opens().map((b) => b.textContent)).toEqual(["111 kg体重"]);

  act(() => (opens()[0] as HTMLButtonElement).click());
  await settle(5);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet().textContent).toContain("体重");
  const value = sheet().querySelector("input") as HTMLInputElement;
  expect(value.value).toBe("111");
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    set?.call(value, "110");
    value.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = (root: Element, text: string) =>
    act(() => ([...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement).click());
  press(sheet(), "保存");
  await settle(5);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(opens().map((b) => b.textContent)).toEqual(["110 kg体重"]);

  // Deleting asks once more, then the entry is gone.
  act(() => (opens()[0] as HTMLButtonElement).click());
  await settle(5);
  press(sheet(), "删除");
  await settle(3);
  const ask = document.querySelector('[role="alertdialog"]') as HTMLElement;
  expect(ask.textContent).toContain("删除这条记录？");
  press(ask, "删除");
  await settle(5);
  expect(opens()).toEqual([]);
  expect(home.textContent).not.toContain("体重");
  expect((await deps.db.rpc.latest()).map((r) => r.code)).toEqual(["loinc:8867-4"]);
});

test("logging a weight names the measure only and offers the units a scale reads: kg and lb", async () => {
  const { deps } = await openDeps();
  const page = mount(<HealthApp os={deps.os} sub="add" deps={deps} />);
  await settle(5);
  const weight = [...page.querySelectorAll(".h-common button")].find((b) => b.textContent === "体重") as HTMLButtonElement;
  act(() => weight.click());
  await settle();
  expect(page.querySelector(".h-chosen")?.textContent).toContain("体重");
  expect(page.textContent).not.toContain("loinc:");
  expect([...page.querySelectorAll(".h-seg button")].map((b) => b.textContent)).toEqual(["kg", "lb"]);
});

test("隐私说明 says where the data lives and to back it up, and goes back to 更多", async () => {
  const { deps, went } = await openDeps();
  const page = mount(<HealthApp os={deps.os} sub="privacy" deps={deps} />);
  await settle(5);
  expect(page.textContent).toContain("加密保存在这个浏览器里");
  expect(page.textContent).toContain("请定期在「备份与换设备」里导出备份");
  // Lab-report photos are not offered on pol's host: the page does not speak of them.
  expect(page.textContent).not.toContain("化验单识别完全在本机完成");
  act(() => (page.querySelector(".h-top .h-back") as HTMLButtonElement).click());
  expect(went).toContain("health/more");
});

test("a database that fails its check is not opened: the page says so, offers no retry, and writes nothing", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const nowhere = { keys: async () => [], current: async () => null, scratch: async () => undefined };
  const deps = await createDeps(shell, api, nowhere);
  const { w, log } = loopback({ fail: { evt: "fail", code: "damaged", detail: "page 2: btree" } });
  deps.db = createDbClient({ os: deps.os, spawn: () => w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  const home = mount(<HealthApp os={deps.os} sub="" deps={deps} />);
  await settle(5);
  expect(home.textContent).toContain("本机数据库可能已损坏");
  expect(home.textContent).toContain("数据也没有改动");
  expect(home.textContent).not.toContain("重试");
  // Only the opening message went to the worker: no request followed it.
  expect(log.filter((m) => !(m && typeof m === "object" && "init" in m))).toEqual([]);
  const add = mount(<HealthApp os={deps.os} sub="add" deps={deps} />);
  await settle(3);
  expect(add.textContent).toContain("本机数据库可能已损坏");
});
