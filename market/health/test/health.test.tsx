// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Cell, cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient } from "../src/client/db/client.ts";
import { createHandoff, type Handoff } from "../src/client/db/handoff.ts";
import { createDeps, type Deps, type HealthShell } from "../src/client/deps.ts";
import type { HealthProps, Live } from "../src/client/face.ts";
import { SideNav } from "../src/client/nav.tsx";
import { HealthPage } from "../src/client/page.tsx";
import { LiveCtx } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { AppleState } from "../src/client/sources/apple-state.ts";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.setConfig({ testTimeout: 30_000 });

const ME = "did:zu:test-person";
const WECHAT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40";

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

function wired(shell: Pick<HealthShell, "go" | "toast">, model: HealthModel, backend: ReturnType<typeof quietBackend>) {
  const scan = cell<ScanAsk | null>(null);
  const apple: Cell<AppleState> = cell<AppleState>({ s: "idle" });
  return createDeps(shell, model, { scan, apple, chat: cell<ChatRun | null>(null) }, backend);
}
function liveOf(deps: Deps, handoff?: Handoff): Live {
  const mirror = <T,>(read: () => T, subscribe: (fn: () => void) => () => void) => {
    const c = cell(read());
    subscribe(() => c.set(read()));
    return hookOf(c);
  };
  return {
    useDb: mirror(deps.db.status, deps.db.subscribe),
    useInbox: mirror(deps.inbox.state, deps.inbox.subscribe),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: handoff ? mirror(handoff.state, handoff.subscribe) : hookOf("idle" as const),
    useApple: mirror(deps.apple.getSnapshot, () => () => {}),
    useLan: mirror(deps.lan.live, deps.lan.subscribe),
    useChat: hookOf<ChatRun | null>(null),
    useRooms: hookOf(0),
    useCanteen: hookOf({ status: null, busy: false, fail: null }),
  } as Live;
}
function App({ deps, sub, handoff }: { deps: Deps; sub: string; handoff?: Handoff }) {
  const live = liveOf(deps, handoff);
  return (
    <LiveCtx.Provider value={live}>
      <HealthApp sub={sub} deps={deps} live={live} take={() => void handoff?.take()} />
    </LiveCtx.Provider>
  );
}

const backendCalls: string[] = [];
function quietBackend() {
  return {
    base: "https://backend.test",
    aud: "backend.test",
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      backendCalls.push(String(input));
      return new Response(JSON.stringify(init?.method === "POST" ? {} : { items: [], more: false }), { status: 200 });
    },
  };
}

function standInApi() {
  const kept = new Map<string, string>();
  const asked: string[] = [];
  let secret: Uint8Array | undefined;
  const api: HealthModel = {
    sources: {},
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
  const { kept, asked } = standInApi();
  const props = { ...standardKit(), sub: "", t: domain("health"), useWiring: hookOf({ k: "idle" as const }) } as unknown as HealthProps;
  const page = mount(<HealthPage {...props} />);
  await settle();
  expect(page.textContent).toContain("请在浏览器中打开");
  expect(page.textContent).toContain("健康数据只保存在各个浏览器里，在这里打开会另存一份");
  expect(page.textContent).toContain("复制链接");
  expect(asked).toEqual([]);
  expect(kept.size).toBe(0);
});

test("with a stand-in database, home shows an entry made by hand, and 身份码 makes the person's code from the api", async () => {
  const { api, kept, asked } = standInApi();
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (path: string) => void went.push(path), toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  const inits: { uid: string; hexkey: string }[] = [];
  deps.db = createDbClient({
    os: deps.shell,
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
  expect(inits[0]?.uid).toBe("device");
  expect(kept.has("dbkey")).toBe(true);
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 111, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
  });

  const home = mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(home.querySelector(".h-board-two")?.textContent).toContain("全部数据");
  const all = mount(<App deps={deps} sub="all" />);
  await settle(5);
  expect(all.textContent).toContain("111 kg体重数据来源：手动");

  const id = mount(<App deps={deps} sub="id" />);
  await settle(8);
  expect(id.textContent).toContain("已就绪，可出示给工作人员");
  expect(id.querySelector(".h-qr svg")).not.toBeNull();
  expect(asked).toContain("secret");
  expect(kept.has("p:device:amk")).toBe(true);
});

async function openDeps() {
  const { api } = standInApi();
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (path: string) => void went.push(path), toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  return { deps, went };
}

test("身份码 with no identity on the device says it can't be confirmed, and offers no 去授权 (health asks pol to sign nothing)", async () => {
  const { deps } = await openDeps();
  deps.keys = { ...deps.keys, identityCode: async () => ({ ok: false, code: "denied" }) };
  const page = mount(<App deps={deps} sub="id" />);
  await settle(8);
  expect(page.textContent).toContain("无法确认这台设备的身份");
  expect([...page.querySelectorAll("button")].some((b) => b.textContent === "去授权")).toBe(false);
});

test("AI and 更多 are tab pages and 记录 is not, and there is no 记录 page any more; 更多 lists 隐私说明, then 参考文献, above 开源许可", async () => {
  const { deps, went } = await openDeps();
  for (const sub of ["chat", "more"]) {
    const page = mount(<App deps={deps} sub={sub} />);
    await settle(5);
    expect(page.querySelector(".h-top .h-back")).toBeNull();
    expect(page.querySelector(".h-tabs")).not.toBeNull();
    expect([...(page.querySelector(".h-tabs")?.querySelectorAll("button, a") ?? [])].map((b) => b.textContent)).not.toContain("记录");
  }
  const add = mount(<App deps={deps} sub="add" />);
  await settle(5);
  expect(add.querySelector('[aria-labelledby="h-start-t"]')).not.toBeNull();
  expect(add.textContent).not.toContain("搜索指标名称或编号");
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const about = more.querySelector('[aria-labelledby="h-more-about"]');
  if (!about) throw new Error("no 关于 group");
  const rows = [...about.querySelectorAll("button")].map((b) => b.textContent ?? "");
  expect(rows[0]).toMatch(/^隐私说明/);
  expect(rows[1]).toMatch(/^参考文献/);
  expect(rows[2]).toMatch(/^开源许可/);
  act(() => (about.querySelector("button") as HTMLButtonElement).click());
  expect(went).toContain("health/privacy");
});

test("清空数据 in 备份与换设备 deletes only once the person has typed DELETE (any case), then loads the page again", async () => {
  const { deps } = await openDeps();
  let wiped = 0;
  let reloaded = 0;
  deps.wipe = async () => (wiped++, { ok: true });
  deps.reload = () => void reloaded++;
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  const button = (root: Element, text: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  act(() => button(more, "备份与换设备").click());
  await settle(2);
  act(() => button(sheet(), "清空数据").click());
  await settle(2);
  expect(sheet().textContent).toContain("此操作无法撤销");
  const input = sheet().querySelector("input:not([type=file])") as HTMLInputElement;
  const type = (v: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  for (const near of ["", "DELET", "DELETE NOW"]) {
    type(near);
    expect(button(sheet(), "清空数据").disabled).toBe(true);
  }
  button(sheet(), "清空数据").click();
  expect(wiped).toBe(0);
  type("delete");
  expect(button(sheet(), "清空数据").disabled).toBe(false);
  act(() => button(sheet(), "清空数据").click());
  await settle(3);
  expect(wiped).toBe(1);
  expect(reloaded).toBe(1);
  expect(sheet().textContent).toContain("已清空");
});

test("清空数据 that another tab blocks says so and opens this tab's database again", async () => {
  const { deps } = await openDeps();
  deps.wipe = async () => ({ ok: false, code: "busy" });
  let reloaded = 0;
  deps.reload = () => void reloaded++;
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  const button = (root: Element, text: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  act(() => button(more, "备份与换设备").click());
  await settle(2);
  act(() => button(sheet(), "清空数据").click());
  await settle(2);
  const input = sheet().querySelector("input:not([type=file])") as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "DELETE");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button(sheet(), "清空数据").click());
  await settle(5);
  expect(sheet().textContent).toContain("请关闭其他标签页后再试");
  expect(reloaded).toBe(0);
  expect(deps.db.status().state).toBe("ready");
});

test("with nothing recorded, the 看板 says where to start, and each way in goes where it is done; with data it is gone", async () => {
  const { deps, went } = await openDeps();
  const home = mount(<App deps={deps} sub="" />);
  await settle(5);
  const start = home.querySelector('[aria-labelledby="h-start-t"]') as HTMLElement;
  expect(start.textContent).toContain("开始记录你的健康");
  expect(home.textContent).toContain("数据加密保存在当前浏览器中");
  const press = (root: Element, text: string) =>
    act(() => ([...root.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement).click());
  press(start, "记一项数据");
  press(start, "出示身份码");
  act(() => (home.querySelector(".h-start-link") as HTMLButtonElement).click());
  expect(went).toEqual(["health/chat/new", "health/id", "health/link"]);
  const report = new File(["%PDF-1.4"], "化验单.pdf", { type: "application/pdf" });
  const input = start.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [report] });
  act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(went.at(-1)).toBe("health/chat/new");
  expect(deps.report.take()).toBe(report);
  expect(deps.report.take()).toBeNull();
  press(start, "Apple 健康");
  await settle(2);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();

  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 70, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
  });
  const later = mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(later.querySelector('[aria-labelledby="h-start-t"]')).toBeNull();
  expect(later.textContent).not.toContain("数据加密保存在当前浏览器中");
});

test("an Apple import finished from the getting-started card shows its result: the card stays until the sheet is closed", async () => {
  const { deps } = await openDeps();
  const apple = cell<AppleState>({ s: "idle" });
  deps.apple = apple;
  const rpc = deps.db.rpc;
  deps.db = {
    ...deps.db,
    longOp: async <T,>(_fn: () => Promise<T>): Promise<T> => {
      await rpc.enterManual({
        entries: [{ metric: "loinc:29463-7", value: 70, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
      });
      return { written: 1, added: 1, rejected: {}, records: 1, skipped: 0, broken: 0, own: 0, sources: 1 } as T;
    },
  };
  const live = { ...liveOf(deps), useApple: hookOf(apple) };
  const home = mount(
    <LiveCtx.Provider value={live}>
      <HealthApp sub="" deps={deps} live={live} take={() => {}} />
    </LiveCtx.Provider>,
  );
  await settle(5);
  act(() =>
    (
      [...home.querySelectorAll('[aria-labelledby="h-start-t"] button')].find((b) =>
        b.textContent?.includes("Apple 健康"),
      ) as HTMLButtonElement
    ).click(),
  );
  await settle(2);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement | null;
  const input = sheet()?.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new File(["zip"], "export.zip", { type: "application/zip" })], configurable: true });
  act(() => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await vi.waitFor(
    async () => {
      await settle(1);
      expect(home.querySelector(".h-board-two")?.textContent).toContain("全部数据");
      expect(sheet()?.textContent).toContain("导入完成：新增 1 条数据");
    },
    { timeout: 10_000 },
  );
  expect(home.querySelector('[aria-labelledby="h-start-t"]')).not.toBeNull();
  act(() =>
    (
      [...(sheet()?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === "关闭" || b.getAttribute("aria-label") === "关闭",
      ) as HTMLButtonElement
    ).click(),
  );
  await settle(5);
  expect(home.querySelector('[aria-labelledby="h-start-t"]')).toBeNull();
});

test("the getting-started card is there with the network down: every way in is on this device", async () => {
  const { api } = standInApi();
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (path: string) => void went.push(path), toast: () => {} };
  const down = { ...quietBackend(), fetch: async () => Promise.reject(new TypeError("offline")) };
  const deps = await wired(shell, api, down);
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  const home = mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(home.querySelector('[aria-labelledby="h-start-t"]')?.textContent).toContain("开始记录你的健康");
  act(() =>
    (
      [...home.querySelectorAll('[aria-labelledby="h-start-t"] button')].find((b) =>
        b.textContent?.includes("记一项数据"),
      ) as HTMLButtonElement
    ).click(),
  );
  expect(went).toEqual(["health/chat/new"]);
});

test("the wide screen's side panel keeps to the pages, offers the Sleep Room to everyone, lists reports only once there is one, and keeps More at the bottom", () => {
  const h = domain("health");
  const went: string[] = [];
  const labels = (box: Element) => [...box.querySelectorAll(".h-side-i .h-side-l")].map((b) => b.textContent);
  const none = mount(<SideNav here="home" go={(p) => went.push(p)} />);
  expect(none.querySelector(".h-side-t")?.textContent).toBe("PhysiMind");
  expect(none.querySelector("[data-home]")).not.toBeNull();
  expect(none.textContent).not.toContain(h("Reports"));
  expect(none.textContent).not.toContain(h("Local Network Sync"));
  expect(none.textContent).not.toContain(h("Identity code"));
  expect(labels(none)).toEqual([h("Dashboard"), h("Assistant"), h("All Data"), h("About the Sleep Room"), h("More")]);
  const both = mount(<SideNav here="fd" go={(p) => went.push(p)} room={{ room: "e1-west", name: "E1 West" }} reports={["seca", "fd"]} />);
  expect(labels(both)).toEqual([
    h("Dashboard"),
    h("Assistant"),
    h("All Data"),
    "E1 West",
    h("Body Fat & Muscle"),
    h("Jump & Power"),
    h("More"),
  ]);
  expect(both.querySelector(".h-side-n")?.textContent).toBe(`, ${h("Checked in")}`);
  expect(both.querySelector('[aria-current="page"] .h-side-l')?.textContent).toBe(h("Jump & Power"));
  for (const b of both.querySelectorAll<HTMLButtonElement>(".h-side-i")) act(() => b.click());
  expect(went).toEqual(["health", "health/chat", "health/all", "health/sleep-room/stay", "health/seca", "health/fd", "health/more"]);
  const before = [...went];
  const left = mount(<SideNav here="room" go={(p) => went.push(p)} roomPast />);
  expect(left.querySelector(".h-side-n")).toBeNull();
  expect(left.textContent).not.toContain("E1 West");
  expect(left.querySelector('[aria-current="page"] .h-side-l')?.textContent).toBe(h("Stay History"));
  act(() => left.querySelector<HTMLButtonElement>('[aria-current="page"]')?.click());
  expect(went.slice(before.length)).toEqual(["health/sleep-room/history"]);
  const loading = mount(<SideNav here="home" go={() => {}} roomKnown={false} />);
  expect(loading.textContent).not.toContain(h("About the Sleep Room"));
});

test("a DynaMo test shows its best on the dashboard, and all data has a card that opens its report, without its raw rows", async () => {
  const { deps, went } = await openDeps();
  const dyn = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "ingest", "dynamo-result.json"), "utf8")) as {
    device: string;
    at: number;
    tz: number;
    obs: { t?: number }[];
  };
  await deps.db.rpc.ingest({
    doc: { v: 1, id: "dyn-1", uid: "did:zu:test-person", src: `lab:${dyn.device}`, at: dyn.at, tz: dyn.tz, obs: dyn.obs },
  });
  const board = mount(<App deps={deps} sub="" />);
  await settle(8);
  expect(board.querySelector(".h-ci-h b")?.textContent).toMatch(/\d+/);
  const home = mount(<App deps={deps} sub="all" />);
  await settle(8);
  const card = [...home.querySelectorAll<HTMLButtonElement>(".h-report")].find(
    (b) => b.querySelector("b")?.textContent === domain("health")("Shoulder flexion"),
  );
  expect(card).toBeDefined();
  expect(home.textContent).not.toContain(domain("health")("Tested movement"));
  expect(home.textContent).not.toContain(domain("health")("Force, 5 times per second"));
  act(() => card?.click());
  expect(went).toContain("health/dynamo");
});

test("the app tells its side panel where you are, and lists Reports only with a report", async () => {
  const { deps } = await openDeps();
  const intro = mount(<App deps={deps} sub="sleep-room" />);
  await settle(5);
  expect(intro.querySelector('.h-side [aria-current="page"] .h-side-l')?.textContent).toBe(domain("health")("About the Sleep Room"));
  expect(intro.querySelector(".h-side")?.textContent).not.toContain(domain("health")("Reports"));
  expect(intro.querySelector(".h-room-page h1")?.textContent).toContain(domain("health")("Sleep Room"));
  const home = mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(home.querySelector('.h-side [aria-current="page"] .h-side-l')?.textContent).toBe(domain("health")("Dashboard"));
  expect(home.querySelector(".h-top h1 .h-top-w")?.textContent).toBe("看板");
  await deps.db.rpc.ingest({
    doc: {
      v: 1,
      id: "scan-1",
      uid: "did:zu:test-person",
      src: "lab:seca-mbca-01",
      at: Date.UTC(2026, 10, 17, 9, 8),
      tz: 0,
      obs: [
        { code: "loinc:29463-7", v: 70, u: "kg" },
        { code: "x:seca/zsmi", v: 0.5, u: "{#}" },
      ],
    },
  });
  const seca = mount(<App deps={deps} sub="seca" />);
  await settle(5);
  expect(seca.querySelector(".h-side")?.textContent).toContain("报告");
  expect(seca.querySelector('.h-side [aria-current="page"] .h-side-l')?.textContent).toBe(domain("health")("Body Fat & Muscle"));
  expect(seca.querySelector(".h-side")?.textContent).not.toContain(domain("health")("Jump & Power"));
});

test("更多 lists every way in with how far each has come; 身份码 says how to move to a new phone in the person's words", async () => {
  const { deps } = await openDeps();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  expect(more.textContent).toContain("数据来源");
  expect(more.textContent).not.toContain("Health Connect");
  const rows = [...(more.querySelector('[aria-labelledby="h-more-src"]')?.querySelectorAll(".h-rowbtn") ?? [])];
  expect(rows.map((r) => r.querySelector(".h-rowbtn-l")?.textContent)).toEqual([
    "管理数据",
    "Apple 健康",
    "WHOOP",
    "Oura",
    "Withings",
    "Polar",
    "Wahoo",
    "检测室",
  ]);
  expect(rows[1]?.textContent).toContain("未导入");
  expect(rows[2]?.textContent).toContain("未连接");
  expect(rows[3]?.textContent).toContain("未连接");
  expect(rows[4]?.textContent).toContain("未连接");
  expect(rows[5]?.textContent).toContain("未连接");
  expect(rows[6]?.textContent).toContain("未连接");

  const id = mount(<App deps={deps} sub="id" />);
  await settle(8);
  expect(id.textContent).toContain(
    "在新手机上打开 PhysiMind → 更多 → 连接其他设备 → 出示连接码，再用旧手机扫描。两部手机会使用同一个身份码",
  );

  const link = [...(more.querySelector('[aria-labelledby="h-more-link"]')?.querySelectorAll(".h-rowbtn-l") ?? [])].map(
    (r) => r.textContent,
  );
  expect(link).toEqual(["局域网同步", "连接记录", "连接其他设备"]);
  expect(id.textContent).not.toContain("ZU");
});

test("连接其他设备 asks which side this device is; with no health identity here there is nothing to hand over, so it can't scan", async () => {
  const { deps, went } = await openDeps();
  const scanButton = (page: HTMLElement) => [...page.querySelectorAll("button")].find((b) => b.textContent === "扫描连接码");
  const none = mount(<App deps={deps} sub="link" />);
  await settle(5);
  expect(none.querySelector(".h-top")?.textContent).toContain("连接其他设备");
  expect(none.textContent).toContain("这台是新设备");
  expect(none.textContent).toContain("这台已在使用");
  expect(none.textContent).toContain("这台设备还没有可以发送的 PhysiMind 身份");
  expect(scanButton(none)?.disabled).toBe(true);
  act(() => [...none.querySelectorAll("button")].find((b) => b.textContent === "出示连接码")?.click());
  expect(went).toContain("health/link/join");

  await deps.account.adopt(new Uint8Array(32).fill(7));
  const has = mount(<App deps={deps} sub="link" />);
  await settle(5);
  expect(has.textContent).not.toContain("这台设备还没有可以发送的 PhysiMind 身份");
  expect(scanButton(has)?.disabled).toBe(false);
  act(() => scanButton(has)?.click());
  expect(went).toContain("health/link/give");
});

test("出示连接码 shows the code as text beside the QR, and 复制 copies exactly what the QR holds", async () => {
  const { deps } = await openDeps();
  const copied: string[] = [];
  deps.copy = async (text) => void copied.push(text) || true;
  deps.link = { ...deps.link, wait: () => new Promise(() => {}) };
  const page = mount(<App deps={deps} sub="link/join" />);
  await settle(8);
  const code = page.querySelector(".h-copy code")?.textContent ?? "";
  expect(code).toMatch(/^ZUHL1:[A-Z2-7]{26}:[A-Z2-7]{52}$/);
  expect(deps.link.read(code)).not.toBeNull();
  await act(async () => [...page.querySelectorAll(".h-copy button")].find((b) => b.textContent === "复制")?.click());
  expect(copied).toEqual([code]);
});

test("局域网同步 shows each device as it stands, asks before a first sync, and its switch turns sync off here", async () => {
  const { deps } = await openDeps();
  const answers: [string, boolean][] = [];
  let live = {
    clock_off: false,
    peers: [
      { device: "a".repeat(32), name: "Health 0.4 · macos", state: "asking" as const, asking: { ask: "join" as const, imports: 3 } },
      { device: "b".repeat(32), name: "", state: "up_to_date" as const, last_synced: 1_795_000_000_000 },
    ],
  };
  const subs = new Set<() => void>();
  deps.lan.live = () => live;
  deps.lan.subscribe = (fn) => {
    subs.add(fn);
    return () => subs.delete(fn);
  };
  deps.lan.answer = async (device, allow) => {
    answers.push([device, allow]);
    live = {
      ...live,
      peers: live.peers.map((p) => (p.device === device ? { device, name: p.name, state: "syncing" as const } : p)) as typeof live.peers,
    };
    for (const f of subs) f();
  };
  const page = mount(<App deps={deps} sub="sync" />);
  await settle(5);
  expect(page.textContent).toContain("Mac 版 Health");
  expect(page.textContent).toContain("第一次和这台设备同步");
  expect(page.textContent).toContain("另一台设备");
  expect(page.textContent).toContain("已是最新");
  act(() => ([...page.querySelectorAll("button")].find((b) => b.textContent === "同步") as HTMLButtonElement).click());
  await settle(3);
  expect(answers).toEqual([["a".repeat(32), true]]);
  expect(page.textContent).toContain("正在同步");
  act(() => (page.querySelector("[role=switch]") as HTMLButtonElement).click());
  await settle(3);
  expect((await deps.sync.state()).enabled).toBe(false);
  expect(page.textContent).not.toContain("Mac 版 Health");
});

test("a value entered by hand opens from all data, and is changed or deleted; another source's value does not open", async () => {
  const { deps } = await openDeps();
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 111, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
  });
  await deps.db.rpc.importLink({
    connector: "whoop",
    userId: "w-1",
    rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 18, 3), tz_min: 480, value: 61 }],
  });
  const home = mount(<App deps={deps} sub="all" />);
  await settle(5);
  const opens = () => [...home.querySelectorAll(".h-open")];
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

test("a day's total made of several entries can't be edited as if it were one of them", async () => {
  const { deps } = await openDeps();
  const at = (h: number) => ({ ms: Date.UTC(2026, 10, 18, h), tz_min: 480 });
  await deps.db.rpc.enterManual({ entries: [{ metric: "loinc:55423-8", value: 3000, unit: "{#}", at: at(2) }] });
  const page = mount(<App deps={deps} sub="all" />);
  await settle(5);
  expect([...page.querySelectorAll(".h-open")].map((b) => b.textContent)).toEqual(["3,000步数"]);
  await deps.db.rpc.enterManual({ entries: [{ metric: "loinc:55423-8", value: 2000, unit: "{#}", at: at(6) }] });
  expect((await deps.db.rpc.latest())[0]).toMatchObject({ value: 5000, summed: true });
  const again = mount(<App deps={deps} sub="all" />);
  await settle(5);
  expect(again.textContent).toContain("5,000步数");
  expect(again.querySelector(".h-open")).toBeNull();
});

test("a report opened from all data goes back to all data, and from the dashboard back to the dashboard", async () => {
  const { deps, went } = await openDeps();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const show = async (sub: string) => {
    act(() => root.render(<App deps={deps} sub={sub} />));
    await settle(3);
  };
  const back = () => act(() => box.querySelector<HTMLButtonElement>(".h-top button")?.click());
  await show("all");
  await show("seca");
  back();
  expect(went.at(-1)).toBe("health/all");
  await show("all");
  back();
  expect(went.at(-1)).toBe("health");
  await show("");
  await show("seca");
  back();
  expect(went.at(-1)).toBe("health");
  await show("all");
  act(() => [...box.querySelectorAll<HTMLButtonElement>(".h-side-i")].find((b) => b.textContent?.includes("睡眠房"))?.click());
  await show("sleep-room");
  back();
  expect(went.at(-1)).toBe("health");
});

test("隐私说明 says where the data lives and to back it up, and goes back to 更多", async () => {
  const { deps, went } = await openDeps();
  const page = mount(<App deps={deps} sub="privacy" />);
  await settle(5);
  expect(page.textContent).toContain("加密保存在这个浏览器里");
  expect(page.textContent).toContain("请定期在「备份与换设备」里导出备份");
  expect(page.textContent).toContain("报告加密发送到已验证的 Phala 可信硬件识别");
  expect(page.textContent).toContain("WHOOP");
  expect(page.textContent).not.toContain("后续会推出");
  expect(page.textContent).toContain("这些数据不会用于广告或出售，只按本页写的方式共享。");
  expect(page.textContent).toContain("除了下面的匿名用户量统计，不发送其他任何内容。");
  expect(page.textContent).toContain("不包含任何健康数据、账号、设备 ID 或能识别你的信息");
  act(() => (page.querySelector(".h-top .h-back") as HTMLButtonElement).click());
  expect(went).toContain("health/more");
});

test("a database that fails its check is not opened: the page says so, offers no retry, and writes nothing", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  const { w, log } = loopback({ fail: { evt: "fail", code: "damaged", detail: "page 2: btree" } });
  deps.db = createDbClient({ os: deps.shell, spawn: () => w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  const home = mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(home.textContent).toContain("本机数据库可能已损坏");
  expect(home.textContent).toContain("数据没有改动");
  expect(home.textContent).not.toContain("重试");
  expect(log.filter((m) => !(m && typeof m === "object" && "init" in m))).toEqual([]);
  const more = mount(<App deps={deps} sub="more" />);
  await settle(3);
  expect(more.textContent).toContain("本机数据库可能已损坏");
});

test("held in another tab: the page offers 在这里使用, which asks that tab over the channel; a page that let go says so and can take it back", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  const { w } = loopback({ fail: { evt: "fail", code: "busy" } });
  deps.db = createDbClient({ os: deps.shell, spawn: () => w, storage: {}, hold: () => () => {} });
  const sent: unknown[] = [];
  deps.channel = () => ({ onmessage: null, postMessage: (m) => sent.push(m), close() {} });
  const handoff = createHandoff({ db: deps.db, channel: deps.channel() });
  const home = mount(<App deps={deps} sub="" handoff={handoff} />);
  await settle(5);
  expect(home.textContent).toContain("已在另一个标签页打开");
  const use = [...home.querySelectorAll("button")].find((b) => b.textContent === "在这里使用") as HTMLButtonElement;
  act(() => use.click());
  await settle(5);
  expect(sent).toEqual([{ t: "ask" }]);
  expect(home.textContent).toContain("正在请求…");

  await act(async () => deps.db.yieldTo());
  await settle(3);
  expect(home.textContent).toContain("已在另一个标签页继续使用");
  expect([...home.querySelectorAll("button")].some((b) => b.textContent === "在这里使用")).toBe(true);
});

test("数据来源: each time data came in is listed under its source, opens with what it holds, and is deleted only after asking twice", async () => {
  const { deps, went } = await openDeps();
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 70, unit: "kg", at: { ms: Date.UTC(2026, 10, 17, 4), tz_min: 480 } }],
  });
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 71, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
  });
  await deps.db.rpc.importLink({
    connector: "whoop",
    userId: "w-1",
    rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 18, 3), tz_min: 480, value: 61 }],
  });
  const press = (root: Element, text: string) =>
    act(() => ([...root.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement).click());

  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  press(more, "管理数据");
  expect(more.textContent).toContain("未导入");
  expect(went.at(-1)).toBe("health/sources");

  const list = mount(<App deps={deps} sub="sources" />);
  await settle(5);
  expect(list.textContent).toContain("手动2 次");
  expect(list.textContent).toContain("WHOOP1 次");

  const page = mount(<App deps={deps} sub="sources/manual" />);
  await settle(5);
  const rows = () => [...page.querySelectorAll(".h-rows .h-rowbtn")];
  expect(rows()).toHaveLength(2);
  act(() => (rows()[0] as HTMLButtonElement).click());
  await settle(5);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet().textContent).toContain("共 1 条");
  expect(sheet().textContent).toContain("71");

  press(sheet(), "删除这一次");
  await settle(3);
  const ask = () => document.querySelector('[role="alertdialog"]') as HTMLElement;
  expect(ask().textContent).toContain("将删除 1 条数据");
  press(ask(), "删除");
  await settle(3);
  expect(ask().textContent).toContain("删除后无法恢复");
  press(ask(), "取消");
  await settle(3);
  expect((await deps.db.rpc.batches({ connector: "manual" })).length).toBe(2);

  press(sheet(), "删除这一次");
  await settle(3);
  press(ask(), "删除");
  await settle(3);
  press(ask(), "确定删除");
  await settle(5);
  expect((await deps.db.rpc.batches({ connector: "manual" })).length).toBe(1);
  expect(rows()).toHaveLength(1);
  expect((await deps.db.rpc.latest()).find((r) => r.code === "loinc:29463-7")?.value).toBe(70);
});

test("deleting one batch with real taps keeps its sheet open until the delete runs, and leaves the page usable", async () => {
  const { deps } = await openDeps();
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 70, unit: "kg", at: { ms: Date.UTC(2026, 10, 17, 4), tz_min: 480 } }],
  });
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 71, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
  });
  const tap = (el: HTMLElement) =>
    act(() => {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "mouse", button: 0 }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType: "mouse", button: 0 }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
      el.click();
    });
  const button = (root: Element | null, text: string) =>
    [...(root?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
  const sheet = () => document.querySelector('[role="dialog"]');
  const ask = () => document.querySelector('[role="alertdialog"]');

  const page = mount(<App deps={deps} sub="sources/manual" />);
  await settle(5);
  tap(page.querySelector(".h-rows .h-rowbtn") as HTMLButtonElement);
  await settle(5);
  tap(button(sheet(), "删除这一次"));
  await settle(3);
  tap(button(ask(), "删除"));
  await settle(3);
  expect(sheet()).not.toBeNull();
  tap(button(ask(), "确定删除"));
  await settle(5);
  expect((await deps.db.rpc.batches({ connector: "manual" })).length).toBe(1);
  expect(document.body.style.pointerEvents).not.toBe("none");
  expect(sheet()).toBeNull();
});

test("数据来源: WHOOP has no delete for one sync, and deleting it all disconnects it", async () => {
  const { deps, went } = await openDeps();
  await deps.db.rpc.importLink({
    connector: "whoop",
    userId: "w-1",
    rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 18, 3), tz_min: 480, value: 61 }],
  });
  let disconnected = 0;
  deps.whoop.disconnect = async () => void disconnected++;
  const press = (root: Element, text: string) =>
    act(() => ([...root.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement).click());
  const page = mount(<App deps={deps} sub="sources/whoop" />);
  await settle(5);
  act(() => (page.querySelector(".h-rows .h-rowbtn") as HTMLButtonElement).click());
  await settle(5);
  const sheet = document.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet.textContent).toContain("共 1 条");
  expect(sheet.textContent).not.toContain("删除这一次");
  act(() => (sheet.querySelector("button[aria-label]") as HTMLButtonElement | null)?.click());
  await settle(3);

  press(page, "删除全部并断开");
  await settle(3);
  const ask = () => document.querySelector('[role="alertdialog"]') as HTMLElement;
  expect(ask().textContent).toContain("并断开 WHOOP");
  press(ask(), "删除");
  await settle(3);
  press(ask(), "确定删除");
  await settle(5);
  expect(await deps.db.rpc.sources()).toEqual([]);
  expect(disconnected).toBe(1);
  expect(went.at(-1)).toBe("health/sources");
});

test("数据来源 opened before the database is: it reads once the database opens, not 无法读取数据", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  const page = mount(<App deps={deps} sub="sources" />);
  await settle(3);
  await act(async () => void (await deps.db.open()));
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 70, unit: "kg", at: { ms: Date.UTC(2026, 10, 17, 4), tz_min: 480 } }],
  });
  const again = mount(<App deps={deps} sub="sources" />);
  await settle(5);
  expect(page.textContent).not.toContain("无法读取数据");
  expect(again.textContent).toContain("手动1 次");
});

test.each(["seca", "fd", "bike", "dynamo"])(
  "the %s report page keeps what it shows while the database opens again, and says so when it can't open",
  async (sub) => {
    const { deps } = await openDeps();
    const h = domain("health");
    const db = deps.db;
    let status: ReturnType<typeof db.status> = db.status();
    const heard = new Set<() => void>();
    deps.db = {
      ...db,
      status: () => status,
      subscribe: (f) => {
        heard.add(f);
        return () => heard.delete(f);
      },
    };
    const turn = async (next: typeof status) => {
      await act(async () => {
        status = next;
        for (const f of heard) f();
      });
      await settle(3);
    };
    const page = mount(<App deps={deps} sub={sub} />);
    await settle(5);
    expect(page.querySelector(".h-rw")).toBeNull();
    const title = page.querySelector("h1")?.textContent;
    await turn({ state: "opening" });
    expect(page.querySelector(".h-rw")).toBeNull();
    await turn({ state: "fail", code: "key" });
    expect(page.querySelector("h1")?.textContent).toBe(title);
    expect(page.querySelector(".h-rw")).toBeNull();
    expect(page.textContent).toContain(h("Try Again"));
  },
);

test.each([
  ["seca", "bodyScans"],
  ["fd", "fdTrials"],
  ["bike", "bikeRides"],
  ["dynamo", "dynamoTests"],
])(
  "the %s report page whose reading fails offers Try Again instead of opening without end, and shows the report after it",
  async (sub, op) => {
    const { deps } = await openDeps();
    const h = domain("health");
    let fail = true;
    const rpc = deps.db.rpc;
    deps.db = {
      ...deps.db,
      rpc: new Proxy(rpc, {
        get: (o, k) => (k === op && fail ? () => Promise.reject(new Error("down")) : Reflect.get(o, k)),
      }),
    };
    const page = mount(<App deps={deps} sub={sub} />);
    await settle(5);
    expect(page.textContent).toContain(h("Can’t read the data."));
    expect(page.textContent).not.toContain(h("Opening…"));
    fail = false;
    await act(async () =>
      ([...page.querySelectorAll("button")].find((b) => b.textContent === h("Try Again")) as HTMLButtonElement).click(),
    );
    await settle(5);
    expect(page.textContent).not.toContain(h("Can’t read the data."));
    expect(page.textContent).not.toContain(h("Opening…"));
  },
);
