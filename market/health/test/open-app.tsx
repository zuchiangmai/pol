import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient, type DbStatus } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { Live } from "../src/client/face.ts";
import type { Net } from "../src/client/lib/health/proto/request.ts";
import type { CanteenView } from "../src/client/meals/canteen.ts";
import { LiveCtx } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { AppleState } from "../src/client/sources/apple-state.ts";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

export const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

export async function openApp(sub: string, setup: (d: Deps) => void | Promise<void>, fetch: Net["fetch"] = async () => new Response("{}")) {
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
    { base: "https://b.test", aud: "b.test", fetch },
  );
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  deps.fd.catchUp = async () => ({ taken: 0, following: false, failed: false });
  deps.bike.catchUp = async () => ({ taken: 0, following: false, failed: false });
  deps.whoop.sync = async () => ({ ok: true, written: 0 }) as Awaited<ReturnType<Deps["whoop"]["sync"]>>;
  deps.calm.set();
  await setup(deps);
  const db = cell<DbStatus>(deps.db.status());
  const canteen = cell<CanteenView>(deps.canteen?.view() ?? { status: null, busy: false, fail: null });
  deps.canteen?.subscribe(() => canteen.set(deps.canteen?.view() ?? canteen.getSnapshot()));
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
    useCanteen: hookOf(canteen),
  } as unknown as Live;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const show = async (to: string) => {
    await act(async () =>
      root.render(
        <LiveCtx.Provider value={live}>
          <HealthApp sub={to} deps={deps} live={live} take={() => {}} />
        </LiveCtx.Provider>,
      ),
    );
    await flush();
  };
  await show(sub);
  return { box, deps, db, went, toasts, show };
}
