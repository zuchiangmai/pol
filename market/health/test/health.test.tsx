// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { type Cell, cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { AppleState } from "../src/client/apple-state.ts";
import type { ChatRun } from "../src/client/chat-run.ts";
import { createDbClient } from "../src/client/db/client.ts";
import { createHandoff, type Handoff } from "../src/client/db/handoff.ts";
import { createDeps, type Deps, type HealthShell } from "../src/client/deps.ts";
import type { HealthProps, Live } from "../src/client/face.ts";
import { HealthPage } from "../src/client/page.tsx";
import { LiveCtx, SideNav } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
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
  expect(page.textContent).toContain("健康数据只保存在打开它的浏览器里，在这里打开会另存一份");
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
  expect(home.textContent).toContain("体重");
  expect(home.textContent).toContain("111 kg体重手动");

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

test("身份码 with no identity on the device asks the person to sign in, and offers no 去授权 (health asks pol to sign nothing)", async () => {
  const { deps } = await openDeps();
  deps.keys = { ...deps.keys, identityCode: async () => ({ ok: false, code: "denied" }) };
  const page = mount(<App deps={deps} sub="id" />);
  await settle(8);
  expect(page.textContent).toContain("请先登录你的身份");
  expect([...page.querySelectorAll("button")].some((b) => b.textContent === "去授权")).toBe(false);
});

test("AI and 更多 are tab pages and 记录 is not, and there is no 记录 page any more; 更多 lists 隐私说明 above 开源许可", async () => {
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
  expect(add.querySelector(".h-start")).not.toBeNull();
  expect(add.textContent).not.toContain("搜索指标名称或编号");
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const about = more.querySelector('[aria-labelledby="h-more-about"]');
  if (!about) throw new Error("no 关于 group");
  const rows = [...about.querySelectorAll("button")].map((b) => b.textContent ?? "");
  expect(rows[0]).toMatch(/^隐私说明/);
  expect(rows[1]).toMatch(/^开源许可/);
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
  const start = home.querySelector(".h-start") as HTMLElement;
  expect(start.textContent).toContain("开始记录你的健康");
  expect(home.textContent).toContain("数据加密保存在这台设备上");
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
  expect(later.querySelector(".h-start")).toBeNull();
  expect(later.textContent).not.toContain("数据加密保存在这台设备上");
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
    ([...home.querySelectorAll(".h-start button")].find((b) => b.textContent?.includes("Apple 健康")) as HTMLButtonElement).click(),
  );
  await settle(2);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement | null;
  const input = sheet()?.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new File(["zip"], "export.zip", { type: "application/zip" })], configurable: true });
  act(() => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await vi.waitFor(
    async () => {
      await settle(1);
      expect(home.querySelector(".h-cat")).not.toBeNull();
      expect(sheet()?.textContent).toContain("导入完成：新增 1 条数据");
    },
    { timeout: 10_000 },
  );
  expect(home.querySelector(".h-start")).not.toBeNull();
  act(() =>
    (
      [...(sheet()?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === "关闭" || b.getAttribute("aria-label") === "关闭",
      ) as HTMLButtonElement
    ).click(),
  );
  await settle(5);
  expect(home.querySelector(".h-start")).toBeNull();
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
  expect(home.querySelector(".h-start")?.textContent).toContain("开始记录你的健康");
  act(() =>
    ([...home.querySelectorAll(".h-start button")].find((b) => b.textContent?.includes("记一项数据")) as HTMLButtonElement).click(),
  );
  expect(went).toEqual(["health/chat/new"]);
});

test("the wide screen's side panel: the pages, 报告 only once there is one, 其他设备, 身份码; each goes where it says, and marks where you are", () => {
  const went: string[] = [];
  const labels = (box: Element) => [...box.querySelectorAll(".h-side-i")].map((b) => b.textContent);
  const none = mount(<SideNav here="home" go={(p) => went.push(p)} />);
  expect(none.querySelector(".h-side-t")?.textContent).toBe("PhysiMind");
  expect(none.querySelector("[data-home]")).not.toBeNull();
  expect(none.textContent).not.toContain("报告");
  expect(labels(none)).toEqual(["看板", "健康助理", "更多", "局域网同步", "连接其他设备", "身份码"]);
  const both = mount(<SideNav here="fd" go={(p) => went.push(p)} reports={{ seca: true, fd: true }} />);
  expect(labels(both)).toEqual([
    "看板",
    "健康助理",
    "更多",
    "身体成分报告",
    "VALD ForceDecks 测试记录",
    "局域网同步",
    "连接其他设备",
    "身份码",
  ]);
  expect(both.querySelector('[aria-current="page"]')?.textContent).toBe("VALD ForceDecks 测试记录");
  for (const b of both.querySelectorAll<HTMLButtonElement>(".h-side-i")) act(() => b.click());
  expect(went).toEqual(["health", "health/chat", "health/more", "health/seca", "health/fd", "health/sync", "health/link", "health/id"]);
});

test("the app tells its side panel where you are, and lists 报告 only with a report", async () => {
  const { deps } = await openDeps();
  const sync = mount(<App deps={deps} sub="sync" />);
  await settle(5);
  expect(sync.querySelector('.h-side [aria-current="page"]')?.textContent).toBe("局域网同步");
  expect(sync.querySelector(".h-side")?.textContent).not.toContain("报告");
  const home = mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(home.querySelector('.h-side [aria-current="page"]')?.textContent).toBe("看板");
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
  expect(seca.querySelector('.h-side [aria-current="page"]')?.textContent).toBe("身体成分报告");
  expect(seca.querySelector(".h-side")?.textContent).not.toContain("VALD ForceDecks");
});

test("更多 lists every way in with how far each has come; 身份码 says how to move to a new phone in the person's words", async () => {
  const { deps } = await openDeps();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  expect(more.textContent).toContain("数据来源");
  expect(more.textContent).not.toContain("Health Connect");
  const rows = [...(more.querySelector('[aria-labelledby="h-more-src"]')?.querySelectorAll(".h-rowbtn") ?? [])];
  expect(rows.map((r) => r.querySelector(".h-rowbtn-l")?.textContent)).toEqual(["管理数据", "WHOOP", "Apple 健康", "检测室"]);
  expect(rows[1]?.textContent).toContain("未连接");
  expect(rows[2]?.textContent).toContain("未导入");

  const id = mount(<App deps={deps} sub="id" />);
  await settle(8);
  expect(id.textContent).toContain("在新手机上打开 PhysiMind → 更多 → 连接其他设备 → 出示连接码，再用旧手机扫，新手机就会用同一个身份码");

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

test("a value entered by hand opens from the board, and is changed or deleted; another source's value does not open", async () => {
  const { deps } = await openDeps();
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 111, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
  });
  await deps.db.rpc.importWhoop({
    userId: "w-1",
    rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 18, 3), tz_min: 480, value: 61 }],
  });
  const home = mount(<App deps={deps} sub="" />);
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
  expect(home.textContent).toContain("数据也没有改动");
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
  await deps.db.rpc.importWhoop({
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
  await deps.db.rpc.importWhoop({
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

test("pol: a ForceDecks device's page: the backend names it, the profile is made from the person's, the screen's name shows, a result comes in", async () => {
  const { x25519 } = await import("@noble/curves/ed25519.js");
  const { hpkeSeal } = await import("../src/client/lib/health/proto/hpke.ts");
  const { createFdSelf, FD_INFO } = await import("../src/client/fd-self-flow.ts");
  const { deps, went } = await openDeps();
  deps.profile = { ...deps.profile, get: async () => ({ birth: "1990-05", gender: "Female" }) };
  const sk = x25519.utils.randomSecretKey();
  const pk = Buffer.from(x25519.getPublicKey(sk)).toString("base64url");
  const DEV = "forcedecks-01";
  const FEED = "F".repeat(43);
  const posts: Record<string, unknown>[] = [];
  let lease: Record<string, unknown> | null = null;
  let items: { seq: number; ct: string }[] = [];
  let devState = "available";
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  const ingested: string[] = [];
  let shut = false;
  deps.fd = createFdSelf({
    scratch: (() => {
      const m = new Map<string, unknown>();
      return { get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => void m.set(k, v) };
    })(),
    keys: {
      registeredPk: async () => pk,
      register: async () => ({ ok: true, pk }),
      secret: async () => sk,
      post: async <T,>(_path: string, _type: string, body: Record<string, unknown>) => {
        posts.push(body);
        if (body.op === "profile")
          return { ok: true, body: { ext: "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", feed: FEED, label: "K7Q2", state: "ready" } as T };
        lease = { state: "open", device: DEV, since: Date.now() };
        return { ok: true, body: { state: "opening" } as T };
      },
    },
    net: {
      base: "https://api.example",
      fetch: async (url) => {
        const path = String(url).replace("https://api.example", "");
        if (path === `/h/1/dev/${DEV}`) return json({ kind: "forcedecks", name: "ForceDecks", state: devState, since: 0 });
        if (path.startsWith(`/h/1/fd/${FEED}`)) {
          const after = Number(new URL(String(url)).searchParams.get("after"));
          return json({
            profile: { state: "ready", label: "K7Q2", name: "20261124200002 K7Q2" },
            lease,
            items: items.filter((i) => i.seq > after),
            more: false,
          });
        }
        throw new TypeError("offline");
      },
    },
    ingest: async (doc) => {
      if (shut) throw new Error("closed");
      ingested.push(String(doc.id));
      return "saved";
    },
    profile: () => deps.profile.get(),
    me: () => "c".repeat(64),
    now: () => Date.now(),
  });
  const page = mount(<App deps={deps} sub={`s/${DEV}`} />);
  await settle(8);
  expect(posts[0]).toMatchObject({ op: "profile", device: DEV, birth: "1990-05", gender: "Female" });
  expect(posts[0]).not.toHaveProperty("ethnicity");
  expect(page.textContent).toContain("VALD ForceDecks 自助检测");
  expect(page.textContent).toContain("可以开始检测了");
  expect(deps.db.working()).toBe(false);
  devState = "in_use";
  const press = (label: string) => act(() => [...page.querySelectorAll("button")].find((b) => b.textContent === label)?.click());
  press("开始检测");
  await settle(5);
  expect(page.textContent).toContain("设备正在使用中，请稍后再试");
  expect(posts.length).toBe(1);
  devState = "available";
  press("重试");
  await settle(8);
  expect(posts[1]).toMatchObject({ op: "start", device: DEV });
  expect(posts[1]).not.toHaveProperty("testType");
  expect(page.textContent).toContain("请确认屏幕上方的名字是 20261124200002 K7Q2");
  expect(page.textContent).toContain("点 Stop Recording，再点 Analyse & Save");
  expect(deps.db.working()).toBe(true);
  const wait = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 3_300));
    });
  devState = "unavailable";
  await wait();
  expect(page.textContent).toContain("设备暂时离线，请找工作人员帮忙");
  devState = "in_use";
  await wait();
  expect(page.textContent).not.toContain("设备暂时离线");
  const payload = { v: 1, id: "r-1", device: DEV, at: Date.now(), tz: 480, obs: [{ code: "x:fd/cmj/jump_height", v: 31.2, u: "cm" }] };
  const { enc, ct } = await hpkeSeal(x25519.getPublicKey(sk), new TextEncoder().encode(JSON.stringify(payload)), { info: FD_INFO });
  items = [{ seq: 5, ct: Buffer.from([...enc, ...ct]).toString("base64url") }];
  shut = true;
  await act(async () => {
    await new Promise((r) => setTimeout(r, 3_300));
  });
  await settle(3);
  expect(ingested).toEqual([]);
  expect(page.textContent).toContain("数据已收到，还没存入本机，正在重试…");
  expect(page.textContent).not.toContain("已收到这次检测的结果");
  shut = false;
  await act(async () => {
    await new Promise((r) => setTimeout(r, 3_300));
  });
  await settle(3);
  expect(ingested).toEqual(["r-1"]);
  expect(page.textContent).not.toContain("还没存入本机");
  expect(page.textContent).toContain("已收到这次检测的结果");
  press("查看测试结果");
  expect(went).toContain("health/fd");
  went.length = 0;
  lease = { state: "closed", device: DEV, since: Date.now() };
  await act(async () => {
    await new Promise((r) => setTimeout(r, 3_300));
  });
  await settle(3);
  expect(went).toEqual(["health/fd"]);
  lease = null;
  const again = mount(<App deps={deps} sub={`s/${DEV}`} />);
  await settle(8);
  expect(again.textContent).toContain("可以开始检测了");
  expect(again.textContent).not.toContain("已收到");
  const late = { ...payload, id: "r-2" };
  const sealedLate = await hpkeSeal(x25519.getPublicKey(sk), new TextEncoder().encode(JSON.stringify(late)), { info: FD_INFO });
  items = [...items, { seq: 6, ct: Buffer.from([...sealedLate.enc, ...sealedLate.ct]).toString("base64url") }];
  const third = mount(<App deps={deps} sub={`s/${DEV}`} />);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300));
  });
  await settle(8);
  expect(ingested).toEqual(["r-1", "r-2"]);
  expect(third.textContent).toContain("已收到之前检测的结果");
  expect(third.textContent).not.toContain("已收到这次检测的结果");
}, 45_000);

test("pol: held in another tab, the self-service pages (seca mBCA Pro, ForceDecks, power bike, the QR device page) say so and offer 在这里使用 before any test can start", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  deps.db = createDbClient({
    os: deps.shell,
    spawn: () => loopback({ fail: { evt: "fail", code: "busy" } }).w,
    storage: {},
    hold: () => () => {},
  });
  let asked = 0;
  deps.fd = {
    ...deps.fd,
    kind: async () => {
      asked++;
      return { ok: true, kind: "bike", name: "KICKR BIKE SHIFT" };
    },
  };
  for (const sub of ["s/seca-mbca-01", "s/forcedecks-01", "s/kickr-01", "d/kickr-01"]) {
    const page = mount(<App deps={deps} sub={sub} />);
    await settle(5);
    expect(page.textContent).toContain("已在另一个标签页打开");
    expect([...page.querySelectorAll("button")].map((b) => b.textContent)).toContain("在这里使用");
    expect(page.textContent).not.toContain("开始");
  }
  expect(asked).toBe(0);
});

test("pol: the self-service address says what it can't do: not a self-service device, not found, can't reach the server", async () => {
  const { deps } = await openDeps();
  const say = async (k: Awaited<ReturnType<Deps["fd"]["kind"]>>) => {
    deps.fd = { ...deps.fd, kind: async () => k };
    const page = mount(<App deps={deps} sub="s/room-1" />);
    await settle(5);
    return page.textContent ?? "";
  };
  expect(await say({ ok: true, kind: "lab", name: "Room" })).toContain("这台设备不支持自助检测");
  expect(await say({ ok: false, code: "gone" })).toContain("找不到这台设备");
  const off = await say({ ok: false, code: "network" });
  expect(off).toContain("连不上服务器，请检查网络");
  expect(off).not.toContain("seca");
});

test("pol: leaving the page lets go of the database at once, and coming back opens it again; a tab that gave it away stays away", async () => {
  const { deps } = await openDeps();
  const spawned: ReturnType<typeof loopback>["w"][] = [];
  deps.db = createDbClient({
    os: deps.shell,
    spawn: () => {
      const w = loopback().w;
      spawned.push(w);
      return w;
    },
    storage: {},
    hold: () => () => {},
  });
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(deps.db.status().state).toBe("ready");
  act(() => void dispatchEvent(new Event("pagehide")));
  expect(spawned[0]?.terminated).toBe(true);
  expect(deps.db.status().state).toBe("idle");
  act(() => void dispatchEvent(new Event("pageshow")));
  await settle(5);
  expect(deps.db.status().state).toBe("ready");
  expect(spawned).toHaveLength(2);
  let finish = () => {};
  const importing = deps.db.longOp(() => new Promise<void>((r) => (finish = r)));
  act(() => void dispatchEvent(new Event("pagehide")));
  expect(deps.db.status().state).toBe("ready");
  finish();
  await importing;
  await act(async () => deps.db.yieldTo());
  act(() => void dispatchEvent(new Event("pagehide")));
  act(() => void dispatchEvent(new Event("pageshow")));
  await settle(5);
  expect(deps.db.status().state).toBe("away");
  expect(spawned).toHaveLength(2);
});

test("pol: when the tab holding the database doesn't answer, the page says so plainly and that it keeps trying", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  deps.db = createDbClient({
    os: deps.shell,
    spawn: () => loopback({ fail: { evt: "fail", code: "busy" } }).w,
    storage: {},
    hold: () => () => {},
  });
  const handoff = createHandoff({ db: deps.db, channel: { onmessage: null, postMessage: () => {}, close() {} }, silentMs: 20 });
  const home = mount(<App deps={deps} sub="" handoff={handoff} />);
  await settle(5);
  expect(home.querySelector("[role=alert]")).toBeNull();
  const use = [...home.querySelectorAll("button")].find((b) => b.textContent === "在这里使用") as HTMLButtonElement;
  act(() => use.click());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  expect(home.querySelector("[role=alert]")?.textContent).toBe("另一个标签页没有回应");
  expect(home.textContent).toContain("这里每隔几秒会自动再试");
  expect([...home.querySelectorAll("button")].some((b) => b.textContent === "在这里使用")).toBe(true);
});

test("pol: 更多 shows Health's version, as its package.json says", async () => {
  const { deps } = await openDeps();
  const { VERSION } = await import("../src/client/version.ts");
  const pkg = JSON.parse(readFileSync(`${import.meta.dirname}/../package.json`, "utf8")) as { version: string };
  expect(VERSION).toBe(pkg.version);
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const row = [...more.querySelectorAll(".h-rowstatic")].find((r) => r.textContent?.includes("版本"));
  expect(row?.textContent).toContain(pkg.version);
});

test("导出备份 keeps 导出 enabled and, pressed with a short password, says why on the password field instead of exporting", async () => {
  const { deps } = await openDeps();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  const button = (root: Element, text: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  act(() => button(more, "备份与换设备").click());
  await settle(2);
  act(() => button(sheet(), "导出备份").click());
  await settle(2);
  const go = button(sheet(), "导出");
  expect(go.disabled).toBe(false);
  act(() => go.click());
  await settle(2);
  const pw = sheet().querySelector('input[type="password"]') as HTMLInputElement;
  expect(pw.getAttribute("aria-invalid")).toBe("true");
  const said = document.getElementById(pw.getAttribute("aria-describedby") ?? "");
  expect(said?.textContent).toBe("密码至少 8 位");
});

test("a damaged database offers 清空后导入备份, which opens 清空数据 in 备份与换设备 on 更多", async () => {
  const { api } = standInApi();
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (to: string) => void went.push(to), toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  const { w } = loopback({ fail: { evt: "fail", code: "damaged", detail: "page 2: btree" } });
  deps.db = createDbClient({ os: deps.shell, spawn: () => w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const clear = [...more.querySelectorAll("button")].find((b) => b.textContent === "清空后导入备份") as HTMLButtonElement;
  act(() => clear.click());
  await settle(3);
  expect(went).toContain("health/more");
  const sheet = document.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet.textContent).toContain("此操作无法撤销");
});

test("Privacy and Statistics in More shows the anonymous count on by default; its page turns it off, says nothing was sent, and links to the privacy page", async () => {
  const { deps, went } = await openDeps();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const row = [...more.querySelectorAll("button")].find((b) => b.textContent?.includes("匿名统计用户量")) as HTMLButtonElement;
  expect(row.textContent).toContain("已开启");
  act(() => row.click());
  expect(went).toContain("health/stats");
  const page = mount(<App deps={deps} sub="stats" />);
  await settle(5);
  expect(page.textContent).toContain("每天发送一次不含任何身份信息的计数");
  expect(page.textContent).toContain("还没有发送过任何内容。");
  const sw = page.querySelector('[role="switch"]') as HTMLButtonElement;
  expect(sw.getAttribute("aria-checked")).toBe("true");
  act(() => sw.click());
  await settle(3);
  expect(sw.getAttribute("aria-checked")).toBe("false");
  expect((await deps.count.state()).enabled).toBe(false);
  act(() => ([...page.querySelectorAll("button")].find((b) => b.textContent?.includes("隐私说明")) as HTMLButtonElement).click());
  expect(went).toContain("health/privacy");
});

test("a device with records and no backup for days asks to back up; Back Up Now opens More with Backup and Switching Devices flashing, and a backup starts the count again", async () => {
  const { deps, went } = await openDeps();
  const DAY = 86_400_000;
  for (let i = 0; i < 4; i++)
    await deps.db.rpc.enterManual({
      entries: [{ metric: "loinc:29463-7", value: 80 + i, unit: "kg", at: { ms: Date.now() - i * 60_000, tz_min: 480 } }],
    });
  const later = Date.now() + 10 * DAY;
  deps.now = () => later;
  const saved: string[] = [];
  deps.save = (name) => void saved.push(name);
  deps.db.longOp = async <T,>() => new Blob(["backup"]) as T;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<App deps={deps} sub="" />));
  await settle(5);
  const ask = () => document.querySelector('[role="alertdialog"]') as HTMLElement | null;
  const button = (at: Element, text: string) => [...at.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  expect(ask()?.textContent).toContain("你还没有进行过备份，目前已有 4 次记录。数据会因为浏览器清空缓存而丢失，建议现在备份。");
  expect(ask()?.textContent).not.toContain("天");
  act(() => button(ask() as HTMLElement, "去备份").click());
  await settle(2);
  expect(went.at(-1)).toBe("health/more");
  act(() => root.render(<App deps={deps} sub="more" />));
  await settle(3);
  expect(box.querySelector(".h-flash")?.hasAttribute("data-on")).toBe(true);
  expect(box.querySelector(".h-flash")?.textContent).toBe("备份与换设备");

  act(() => button(box, "备份与换设备").click());
  await settle(2);
  expect(box.querySelector(".h-flash")?.hasAttribute("data-on")).toBe(false);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  act(() => button(sheet(), "导出备份").click());
  await settle(2);
  const type = (input: HTMLInputElement, v: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const [pw, pw2] = [...sheet().querySelectorAll('input[type="password"]')] as HTMLInputElement[];
  type(pw as HTMLInputElement, "a long password");
  type(pw2 as HTMLInputElement, "a long password");
  act(() => button(sheet(), "导出").click());
  await settle(10);
  expect(sheet().textContent).toContain("已导出");
  expect(saved).toHaveLength(1);
  expect(await deps.backups.read()).toMatchObject({ at: later, records: 4, later: null });

  act(() => root.render(<App deps={deps} sub="more" />));
  await settle(3);
  expect(box.querySelector(".h-flash")?.hasAttribute("data-on")).toBe(false);
  act(() => root.unmount());
  document.body.replaceChildren();
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

test("Later closes the reminder and keeps it away for a day; with nothing recorded, or on another page, there is no reminder", async () => {
  const empty = await openDeps();
  empty.deps.now = () => Date.now() + 100 * 86_400_000;
  mount(<App deps={empty.deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  document.body.replaceChildren();

  const { deps } = await openDeps();
  for (let i = 0; i < 4; i++)
    await deps.db.rpc.enterManual({
      entries: [{ metric: "loinc:29463-7", value: 80 + i, unit: "kg", at: { ms: Date.now() - i * 60_000, tz_min: 480 } }],
    });
  let now = Date.now() + 6 * 86_400_000;
  deps.now = () => now;
  mount(<App deps={deps} sub="more" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  document.body.replaceChildren();
  mount(<App deps={deps} sub="" />);
  await settle(5);
  const ask = document.querySelector('[role="alertdialog"]') as HTMLElement;
  expect(ask.textContent).toContain("你还没有进行过备份");
  act(() => ([...ask.querySelectorAll("button")].find((b) => b.textContent === "稍后") as HTMLButtonElement).click());
  await settle(2);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect((await deps.backups.read()).later).toBe(now);
  document.body.replaceChildren();
  now += 86_400_000 - 1;
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  document.body.replaceChildren();
  now += 1;
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("目前已有 4 次记录");
});

test("after an earlier backup the reminder says how many days ago it was and how many records came since", async () => {
  const { deps } = await openDeps();
  const DAY = 86_400_000;
  await deps.backups.backedUp(Date.now() - DAY, { records: 0, first: null, last: null });
  for (let i = 0; i < 4; i++)
    await deps.db.rpc.enterManual({
      entries: [{ metric: "loinc:29463-7", value: 80 + i, unit: "kg", at: { ms: Date.now() - i * 60_000, tz_min: 480 } }],
    });
  deps.now = () => Date.now() + 5 * DAY;
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    "你已经 6 天没有备份了，期间新增了 4 次记录。数据仅存储于当前浏览器中，建议现在备份。",
  );
});
