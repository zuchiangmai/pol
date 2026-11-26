// @vitest-environment happy-dom
//
// 健康's screens, each drawn as kept in screens/: the page's own (opened in an app's built-in browser, opening,
// failed to open) and, over a stand-in database (V0.2's handlers on node:sqlite, as in health.test.tsx), the
// screens that do not depend on the clock or on random keys. A change to how a screen looks shows here, and its kept
// HTML is changed with it, on purpose. Every value is invented.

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
import type { AppleState } from "../src/client/apple-state.ts";
import { createDbClient } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { HealthProps, Live, Wiring } from "../src/client/face.ts";
import type { FdView } from "../src/client/fd-self-flow.ts";
import { HealthPage } from "../src/client/page.tsx";
import { LiveCtx } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

/* the version would change the kept 更多 screen at every release */
vi.mock("../src/client/version.ts", () => ({ VERSION: "0.0.0" }));

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

/** The page's wiring over a stand-in database and backend: nothing leaves the test. */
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
  const deps = createDeps({ go: () => {}, toast: () => {} }, model, { scan: cell<ScanAsk | null>(null), apple }, backend);
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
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
  failed: () => page({ k: "failed" }),
  add: () => app("add"),
  more: () => app("more"),
  privacy: () => app("privacy"),
  licenses: () => app("licenses"),
  links: () => app("link/list", linked),
  "fd-profile": () => app("s/forcedecks-01", fdAs(null)),
  "fd-open": () => app("s/forcedecks-01", fdAs({ state: "open", since: 0, code: null })),
  "fd-lab": () =>
    app("s/room-1", async (deps) => {
      deps.fd = { ...deps.fd, kind: async () => ({ ok: true, kind: "lab", name: "Room" }) };
    }),
  /* pol: the 看板 on the 晨光草地 backdrop: with nothing yet (where to start), and with one value */
  home: () => app(""),
  "home-data": () =>
    app("", async (deps) => {
      await deps.db.rpc.enterManual({
        entries: [{ metric: "loinc:29463-7", value: 71.2, unit: "kg", at: { ms: Date.UTC(2026, 10, 18, 4), tz_min: 480 } }],
      });
    }),
};

/** pol: a ForceDecks device's page as the backend would have it: no profile here yet, or one with this lease */
function fdAs(lease: FdView["lease"] | null) {
  return async (deps: Deps) => {
    const view: FdView = { profile: { state: "ready", label: "K7Q2", name: "20261124200002 K7Q2", code: null }, lease };
    deps.fd = {
      ...deps.fd,
      kind: async () => ({ ok: true, kind: "forcedecks", name: "VALD ForceDecks", state: "available", since: 0 }),
      saved: async () => (lease ? { ext: "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", feed: "F".repeat(43), label: "K7Q2" } : null),
      check: async () => ({ ok: true, view, taken: 0, bad: 0 }),
      follow: () => () => {},
    };
  };
}

/** 连接记录 with two links, at fixed times, of a fixed account: one handed over from here, one received here */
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

// After the kept screens: the ids React gives fields count up across the file.
/** HealthApp at the address in `sub`, so that deps.shell.go moves it */
function At({ sub, deps, live }: { sub: Cell<string>; deps: Deps; live: Live }) {
  return <HealthApp sub={useSyncExternalStore(sub.subscribe, sub.getSnapshot)} deps={deps} live={live} take={() => {}} />;
}

/** A seca measurement as the backend hands it over: two values, one of seca's own */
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
    pending: async () => false,
    shouldWarn: async () => ({ warn: false, queue: 0 }),
    start: async () => ({ ok: true }),
    poll: async () => {
      /* held until the steps have been looked at: the page waits meanwhile */
      await measured;
      await deps.db.rpc.ingest({ doc: scan("new", newer) });
      return { state: "ready", at: newer };
    },
    pdfFor: async () => null,
  } as Deps["seca"];
  /* the backend says this device is the seca one */
  deps.fd = { ...deps.fd, kind: async () => ({ ok: true, kind: "seca", name: "seca mBCA Pro" }) };
  const db = cell(deps.db.status());
  deps.db.subscribe(() => db.set(deps.db.status()));
  const live = {
    useDb: hookOf(db),
    useInbox: hookOf(deps.inbox.state()),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: hookOf("idle" as const),
    useApple: hookOf(deps.apple.getSnapshot()),
    useLan: hookOf(deps.lan.live()),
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
  /* first the device's photo and Start, no steps yet (as on the ForceDecks page) */
  expect(box.querySelector(".h-dev-photo img")?.getAttribute("alt")).toBe("seca mBCA Pro");
  expect(box.querySelector(".h-steps")).toBeNull();
  const start = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("开始检测"));
  if (!start) throw new Error(box.innerHTML);
  await act(async () => start.click());
  await settle();
  /* then the steps as the device's screen goes: BIA, the warning, the date of birth, then the report here */
  const steps = [...box.querySelectorAll(".h-steps li")].map((li) => li.textContent ?? "");
  expect(steps).toHaveLength(5);
  expect(steps[1]).toContain("BIA");
  expect(box.textContent).toContain("脱掉袜子");
  expect(steps[2]).toContain("Authorized personnel only");
  expect(steps[3]).toContain("Date of birth");
  expect(steps[4]).toContain("刷新页面");
  measure();
  await settle(10);
  expect(sub.getSnapshot()).toBe("seca");
  const top = box.querySelector(".h-top, header")?.textContent ?? box.textContent ?? "";
  expect(top).toContain(fmt.dateTime(newer, { dateStyle: "medium", timeStyle: "short" }));
  act(() => root.unmount());
  deps.db.close();
});
