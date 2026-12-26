// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient, type DbStatus } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { Live } from "../src/client/face.ts";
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

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

async function open(sub: string, setup: (d: Deps) => void) {
  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {},
    secret: async () => new Uint8Array(32).fill(5),
    scratch: { get: async (k) => kept.get(k), set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)) },
  };
  const went: string[] = [];
  const toasts: string[] = [];
  const deps = createDeps(
    { go: (p) => void went.push(p), toast: (m) => void toasts.push(m) },
    model,
    { scan: cell<ScanAsk | null>(null), apple: cell<AppleState>({ s: "idle" }), chat: cell<ChatRun | null>(null) },
    { base: "https://b.test", aud: "b.test", fetch: async () => new Response("{}") },
  );
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  deps.fd.catchUp = async () => ({ taken: 0, following: false, failed: false });
  deps.bike.catchUp = async () => ({ taken: 0, following: false, failed: false });
  deps.whoop.sync = async () => ({ ok: true, written: 0 }) as Awaited<ReturnType<Deps["whoop"]["sync"]>>;
  setup(deps);
  const db = cell<DbStatus>(deps.db.status());
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const live = {
    useDb: hookOf(db),
    useInbox: hookOf(deps.inbox.state()),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: hookOf("idle" as const),
    useApple: hookOf(deps.apple.getSnapshot()),
    useLan: hookOf(deps.lan.live()),
    useChat: hookOf(cell<ChatRun | null>(null)),
    useRooms: hookOf(0),
  } as unknown as Live;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await act(async () =>
    root.render(
      <LiveCtx.Provider value={live}>
        <HealthApp sub={sub} deps={deps} live={live} take={() => {}} />
      </LiveCtx.Provider>,
    ),
  );
  await flush();
  return { box, deps, went, toasts };
}

test("the seca mBCA Pro page opened again during a measurement goes back to waiting, asks again, and shows the result on the same page when it comes", async () => {
  const answers = ["waiting", "waiting", "ready"];
  let asked = 0;
  const { box, went } = await open("s/seca-mbca-01", (d) => {
    d.fd.kind = async () => ({ ok: true, kind: "seca", name: "seca mBCA Pro" });
    d.seca.idp = async () => "1234567890";
    d.seca.pending = async () => Date.now() - 60_000;
    d.seca.poll = async () => {
      const s = answers[Math.min(asked++, answers.length - 1)];
      return s === "ready" ? { state: "ready", at: Date.now() } : { state: "waiting" };
    };
  });
  expect(box.textContent).toContain("正在等待结果");
  expect(asked).toBe(1);
  await flush(5_000);
  expect(asked).toBe(2);
  await flush(5_000);
  expect(went).toEqual([]);
  expect(box.textContent).toContain("正在整理数据…");
  expect(box.textContent).not.toContain("放下手机");
});

test("away from the test page, the app keeps asking for a measurement in progress and says when its result came", async () => {
  let asked = 0;
  const { toasts } = await open("", (d) => {
    d.seca.pending = async () => null;
    d.fd.catchUp = async () => {
      asked++;
      return asked < 3 ? { taken: 0, following: true, failed: false } : { taken: 1, following: false, failed: false };
    };
  });
  expect(asked).toBe(1);
  await flush(5_000);
  expect(asked).toBe(2);
  await flush(5_000);
  expect(asked).toBe(3);
  expect(toasts.join(" ")).toContain("收到新的检测结果");
  await flush(30_000);
  expect(asked).toBe(3);
});

test("a seca mBCA Pro measurement in progress is asked about from the dashboard until its result comes", async () => {
  const answers = ["waiting", "ready"];
  let asked = 0;
  const { toasts } = await open("", (d) => {
    d.seca.pending = async () => (asked < 2 ? Date.now() - 60_000 : null);
    d.seca.poll = async () => {
      const s = answers[Math.min(asked++, answers.length - 1)];
      return s === "ready" ? { state: "ready", at: Date.now() } : { state: "waiting" };
    };
  });
  expect(asked).toBe(1);
  await flush(5_000);
  expect(asked).toBe(2);
  expect(toasts.join(" ")).toContain("收到新的检测结果");
  await flush(30_000);
  expect(asked).toBe(2);
});

test("the power bike's test page shows the bike, as the seca mBCA Pro and VALD ForceDecks pages show theirs", async () => {
  const { box } = await open("s/kickr-01", (d) => {
    d.fd.kind = async () => ({ ok: true, kind: "bike", name: "KICKR BIKE SHIFT" });
    vi.stubGlobal(
      "EventSource",
      class {
        addEventListener() {}
        close() {}
      },
    );
  });
  vi.unstubAllGlobals();
  const img = box.querySelector(".h-dev-photo[data-kind=bike] img");
  expect(img?.getAttribute("alt")).toBe("Wahoo KICKR BIKE SHIFT");
  expect(img?.getAttribute("width")).toBe("720");
});
