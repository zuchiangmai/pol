// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Cell, cell } from "@pol/app-kit";
import { linkCode } from "@pol/health-kit/account";
import { domain, fmt } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { FdView } from "../src/client/devices/forcedecks/fd-self-flow.ts";
import { readStamped } from "../src/client/devices/visit/stamped.ts";
import type { HealthProps, Live, Wiring } from "../src/client/face.ts";
import { HealthPage } from "../src/client/page.tsx";
import { LiveCtx } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { AppleState } from "../src/client/sources/apple-state.ts";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

vi.mock("../src/client/version.ts", () => ({ VERSION: "0.0.0" }));

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reduced = window.matchMedia.bind(window);
window.matchMedia = (q: string) =>
  q.includes("prefers-reduced-motion") ? Object.defineProperty(reduced(q), "matches", { value: true }) : reduced(q);

const WECHAT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40";
const agent = navigator.userAgent;
afterEach(() => {
  document.body.replaceChildren();
  Object.defineProperty(navigator, "userAgent", { value: agent, configurable: true });
});

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const settle = async (rounds = 5): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

async function draw(node: React.ReactNode): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  await settle();
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

function page(wiring: Wiring): Promise<string> {
  const props = {
    ...standardKit(),
    sub: "",
    t: domain("health"),
    useWiring: hookOf(wiring),
    rewire: () => {},
    take: () => {},
  } as unknown as HealthProps;
  return draw(<HealthPage {...props} />);
}

async function wired(fetch: typeof globalThis.fetch = async () => new Response(JSON.stringify({ items: [], more: false }))): Promise<Deps> {
  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {},
    secret: async () => new Uint8Array(32).fill(5),
    scratch: { get: async (k) => kept.get(k), set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)) },
  };
  const backend = {
    base: "https://backend.test",
    aud: "backend.test",
    fetch,
  };
  const apple: Cell<AppleState> = cell<AppleState>({ s: "idle" });
  const deps = createDeps(
    { go: () => {}, toast: () => {} },
    model,
    { scan: cell<ScanAsk | null>(null), apple, chat: cell<ChatRun | null>(null) },
    backend,
  );
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  deps.ai.hasShared = async () => false;
  return deps;
}

async function app(sub: string, seed?: (deps: Deps) => Promise<void>, fetch?: typeof globalThis.fetch): Promise<string> {
  const deps = await wired(fetch);
  await seed?.(deps);
  const db = cell(deps.db.status());
  deps.db.subscribe(() => db.set(deps.db.status()));
  const live = {
    useDb: hookOf(db),
    useInbox: hookOf(deps.inbox.state()),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: hookOf("idle" as const),
    useApple: hookOf(deps.apple.getSnapshot()),
    useLan: hookOf(deps.lan.live()),
    useChat: hookOf<ChatRun | null>(null),
    useRooms: hookOf(0),
    useCanteen: hookOf({ status: null, busy: false, fail: null }),
  } as unknown as Live;
  const html = await draw(
    <LiveCtx.Provider value={live}>
      <HealthApp sub={sub} deps={deps} live={live} take={() => {}} />
    </LiveCtx.Provider>,
  );
  deps.db.close();
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  inapp: () => {
    Object.defineProperty(navigator, "userAgent", { value: WECHAT, configurable: true });
    return page({ k: "idle" });
  },
  opening: () => page({ k: "opening" }),
  failed: () => page({ k: "failed", why: "page" }),
  chat: () =>
    app("chat", async (deps) => {
      deps.ai.usable = async () => ({ key: "k", model: "m" });
    }),
  "chat-thread": () =>
    app("chat/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", async (deps) => {
      deps.ai.usable = async () => ({ key: "k", model: "m" });
      const sid = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
      const add = (uid: string, role: "user" | "assistant", blocks: unknown[]) =>
        deps.db.rpc.chatAdd({ session_uid: sid, uid, role, blocks: JSON.stringify(blocks) });
      await add("0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a01", "user", [
        { type: "file", name: "血常规.jpg", size: 1_834_000 },
        { type: "text", text: "上传了「血常规.jpg」" },
      ]);
      await add("0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a02", "assistant", [
        {
          type: "report",
          name: "血常规.jpg",
          sha: "abc",
          scan: true,
          got: {
            day: { y: 2026, m: 11, d: 20 },
            text: "",
            turns: [],
            items: [
              { name: "葡萄糖", v: 5.47, unit: "mmol/L", ref: "3.90–6.10", text: "" },
              { name: "尿酸", v: 512.5, unit: "umol/L", ref: "208–428", flag: "H", text: "" },
              { name: "肌酐", v: 88, unit: "umol/L", ref: "57–111", text: "", unverified: true },
            ],
          },
        },
        { type: "text", text: "**尿酸**偏高，其余在范围内。" },
        { type: "verify", status: "ok", receipts: ["a", "b"] },
        { type: "end", reason: "done" },
      ]);
      await add("0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a03", "user", [{ type: "text", text: "记一下体重 70.5 公斤" }]);
      await add("0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a04", "assistant", [
        { type: "tool_result", name: "propose_records", ok: true, rows: 1 },
        { type: "text", text: "请确认后保存。" },
        {
          type: "records",
          id: "r1",
          items: [{ metric: "loinc:29463-7", name: "体重", value: 70.5, unit: "kg", at: { ms: Date.UTC(2026, 11, 3, 0, 30), tz_min: 0 } }],
        },
        { type: "verify", status: "ok", receipts: ["c"] },
        { type: "end", reason: "done" },
      ]);
    }),
  more: () => app("more"),
  privacy: () => app("privacy"),
  licenses: () => app("licenses"),
  links: () => app("link/list", linked),
  "fd-profile": () => app("s/forcedecks-01", fdAs(null)),
  "fd-open": () => app("s/forcedecks-01", fdAs({ state: "open", since: 0, code: null })),
  "fd-lab": () =>
    app("s/room-1", async (deps) => {
      deps.deviceKind = async () => ({ ok: true, kind: "lab", name: "Room" });
    }),
  home: () => app(""),
  "home-data": () =>
    app("", async (deps) => {
      await deps.db.rpc.enterManual({
        entries: [{ metric: "loinc:29463-7", value: 71.2, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
      });
    }),
};

function fdAs(lease: FdView["lease"] | null) {
  return async (deps: Deps) => {
    deps.now = () => Date.UTC(2026, 10, 24, 4);
    const view: FdView = { profile: { state: "ready", label: "K7Q2", name: "20261124200002 K7Q2", code: null }, lease };
    deps.deviceKind = async () => ({ ok: true, kind: "forcedecks", name: "VALD ForceDecks", state: "available", since: 0 });
    deps.fd = {
      ...deps.fd,
      saved: async () => (lease ? { ext: "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", feed: "F".repeat(43), label: "K7Q2" } : null),
      follow: (_, o) => {
        o.onResult({ ok: true, view, taken: 0, ids: [], bad: 0, unsaved: false });
        return () => {};
      },
    };
  };
}

async function linked(deps: Deps): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const amk = new Uint8Array(32).fill(9);
    await deps.account.adopt(amk);
    const account = (await deps.account.get(false))?.id ?? "";
    vi.setSystemTime(Date.UTC(2026, 10, 20, 6, 3));
    const code = deps.link.read(linkCode("AAAAAAAAAAAAAAAAAAAAAAAAAA", new Uint8Array(32).fill(1)));
    if (!code || !(await deps.link.give(code)).ok) throw new Error("give");
    vi.setSystemTime(Date.UTC(2026, 10, 22, 9, 30));
    await deps.link.adopt({ amk, account, check: "1234 5678" });
  } finally {
    vi.useRealTimers();
  }
}

test("连接记录 lists this device's records with the network down", async () => {
  let down = false;
  const fetch = async () => (down ? Promise.reject(new TypeError("offline")) : new Response(JSON.stringify({})));
  const html = await app(
    "link/list",
    async (deps) => {
      await linked(deps);
      down = true;
    },
    fetch,
  );
  expect(html).toContain("由这台交出");
  expect(html).toContain("从另一台接收");
  expect(html).toContain("1234 5678");
});

for (const [name, make] of Object.entries(SCREENS)) {
  test(`健康's screen ${name} is as kept`, async () => {
    expect(await make()).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}

function At({ sub, deps, live }: { sub: Cell<string>; deps: Deps; live: Live }) {
  return <HealthApp sub={useSyncExternalStore(sub.subscribe, sub.getSnapshot)} deps={deps} live={live} take={() => {}} />;
}

const scan = (id: string, at: number) => ({
  v: 1,
  id,
  uid: "did:zu:test-person",
  src: "lab:seca-mbca-01",
  at,
  tz: 0,
  obs: [
    { code: "loinc:29463-7", v: 70, u: "kg" },
    { code: "x:seca/zsmi", v: 0.5, u: "{#}" },
  ],
});

test("the report the self-service page opens shows the measurement it has just taken", async () => {
  const deps = await wired();
  let measure = () => {};
  const measured = new Promise<void>((r) => {
    measure = r;
  });
  await deps.db.rpc.ingest({ doc: scan("old", Date.UTC(2026, 10, 17, 9, 8)) });
  const newer = Date.UTC(2026, 10, 23, 6, 11);
  deps.seca = {
    ...deps.seca,
    idp: async () => "IDP",
    pending: async () => null,
    shouldWarn: async () => ({ warn: false, queue: 0 }),
    start: async () => ({ ok: true }),
    poll: async () => {
      await measured;
      await deps.db.rpc.ingest({ doc: scan("new", newer) });
      return { state: "ready", at: newer, device: "seca-mbca-01" };
    },
    pdfFor: async () => null,
  } as Deps["seca"];
  deps.deviceKind = async () => ({ ok: true, kind: "seca", name: "SECA mBCA Pro" });
  const db = cell(deps.db.status());
  deps.db.subscribe(() => db.set(deps.db.status()));
  const live = {
    useDb: hookOf(db),
    useInbox: hookOf(deps.inbox.state()),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: hookOf("idle" as const),
    useApple: hookOf(deps.apple.getSnapshot()),
    useLan: hookOf(deps.lan.live()),
    useChat: hookOf<ChatRun | null>(null),
    useRooms: hookOf(0),
    useCanteen: hookOf({ status: null, busy: false, fail: null }),
  } as unknown as Live;
  const sub = cell("s/seca-mbca-01");
  deps.shell.go = (to: string) => sub.set(to.replace(/^health\//, ""));
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <LiveCtx.Provider value={live}>
        <At sub={sub} deps={deps} live={live} />
      </LiveCtx.Provider>,
    ),
  );
  await settle();
  expect(box.querySelector(".h-dev-photo img")?.getAttribute("alt")).toBe("SECA mBCA Pro");
  expect(box.querySelector(".h-down-l")).toBeNull();
  expect(box.textContent).toContain("脱掉鞋子和袜子");
  const press = async (name: string) => {
    const b = [...box.querySelectorAll("button")].find((x) => (x.getAttribute("aria-label") ?? x.textContent)?.includes(name));
    if (!b) throw new Error(box.innerHTML);
    await act(async () => b.click());
    await settle();
  };
  await press("开始，然后放下手机");
  const steps = [...box.querySelectorAll(".h-down-l li")].map((li) => li.textContent ?? "");
  expect(steps).toHaveLength(4);
  expect(steps[1]).toContain("BIA");
  expect(steps[2]).toContain("Authorized personnel only");
  expect(steps[3]).toContain("Date of birth");
  measure();
  await settle(10);
  expect(sub.getSnapshot()).toBe("s/seca-mbca-01");
  await vi.waitFor(() => expect(box.querySelector('button[aria-label="盖章"]')).not.toBeNull(), 4_000);
  expect(box.textContent).toContain("第 2 次到访");
  await press("盖章");
  await press("查看报告");
  expect(sub.getSnapshot()).toBe("seca");
  const top = box.querySelector(".h-top, header")?.textContent ?? box.textContent ?? "";
  expect(top).toContain(fmt.dateTime(newer, { dateStyle: "medium" }));
  expect(await readStamped(deps)).toEqual({ seca: newer });
  act(() => root.unmount());
  deps.db.close();
});
