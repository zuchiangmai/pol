import { type Cell, cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient } from "../src/client/db/client.ts";
import type { Handoff } from "../src/client/db/handoff.ts";
import { createDeps, type Deps, type HealthShell } from "../src/client/deps.ts";
import type { Live } from "../src/client/face.ts";
import { LiveCtx } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { AppleState } from "../src/client/sources/apple-state.ts";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

export const ME = "did:zu:test-person";
export const WECHAT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40";

export const roots: Root[] = [];

export function setupHealthTestEnv(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.setConfig({ testTimeout: 30_000 });
  const agent = navigator.userAgent;
  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.replaceChildren();
    Object.defineProperty(navigator, "userAgent", { value: agent, configurable: true });
  });
}

export const settle = async (rounds = 3): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

export function wired(shell: Pick<HealthShell, "go" | "toast">, model: HealthModel, backend: ReturnType<typeof quietBackend>): Deps {
  const scan = cell<ScanAsk | null>(null);
  const apple: Cell<AppleState> = cell<AppleState>({ s: "idle" });
  return createDeps(shell, model, { scan, apple, chat: cell<ChatRun | null>(null) }, backend);
}

export function liveOf(deps: Deps, handoff?: Handoff): Live {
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

export function App({ deps, sub, handoff }: { readonly deps: Deps; readonly sub: string; readonly handoff?: Handoff }): ReactNode {
  const live = liveOf(deps, handoff);
  return (
    <LiveCtx.Provider value={live}>
      <HealthApp sub={sub} deps={deps} live={live} take={() => void handoff?.take()} />
    </LiveCtx.Provider>
  );
}

export const backendCalls: string[] = [];
export function quietBackend(): {
  base: string;
  aud: string;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
} {
  return {
    base: "https://backend.test",
    aud: "backend.test",
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      backendCalls.push(String(input));
      return new Response(JSON.stringify(init?.method === "POST" ? {} : { items: [], more: false }), { status: 200 });
    },
  };
}

export function standInApi(): { api: HealthModel; kept: Map<string, string>; asked: string[] } {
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

export function mount(node: ReactNode): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(node));
  return container;
}

export async function openDeps(api: Parameters<typeof wired>[1] = standInApi().api): Promise<{ deps: Deps; went: string[] }> {
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (path: string) => void went.push(path), toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  return { deps, went };
}
