// @vitest-environment happy-dom
//
// 健康's screens, each drawn as kept in screens/: the page's own (opened in an app's built-in browser, opening,
// failed to open) and, over a stand-in database (V0.2's handlers on node:sqlite, as in health.test.tsx), the
// screens that do not depend on the clock or on random keys. A change to how a screen looks shows here, and its kept
// HTML is changed with it, on purpose. Every value is invented.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Cell, cell } from "@pol/app-kit";
import { hookOf, standardKit } from "@pol/ui/testing";
import { domain } from "@pol/ui/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { AppleState } from "../src/client/apple-state.ts";
import { createDbClient } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { HealthProps, Live, Wiring } from "../src/client/face.ts";
import { HealthPage } from "../src/client/page.tsx";
import { LiveCtx } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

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
async function wired(): Promise<Deps> {
  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {
      me: cell<string | undefined>("did:zu:test-person"),
      city: cell<{ id: string; name: string } | null>({ id: "did:zu:city", name: "测试城" }),
    },
    secret: async () => new Uint8Array(32).fill(5),
    scratch: { get: async (k) => kept.get(k), set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)) },
    load: () => {},
  };
  const backend = {
    base: "https://backend.test",
    aud: "backend.test",
    fetch: async () => new Response(JSON.stringify({ items: [], more: false })),
  };
  const apple: Cell<AppleState> = cell<AppleState>({ s: "idle" });
  const deps = createDeps(
    { me: () => ({ id: "did:zu:test-person", name: "" }), go: () => {}, toast: () => {} },
    model,
    { scan: cell<ScanAsk | null>(null), apple },
    backend,
  );
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  return deps;
}

async function app(sub: string): Promise<string> {
  const deps = await wired();
  const db = cell(deps.db.status());
  deps.db.subscribe(() => db.set(deps.db.status()));
  const live = {
    useDb: hookOf(db),
    useInbox: hookOf(deps.inbox.state()),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: hookOf("idle" as const),
    useApple: hookOf(deps.apple.getSnapshot()),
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
};

for (const [name, make] of Object.entries(SCREENS)) {
  test(`健康's screen ${name} is as kept`, async () => {
    expect(await make()).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}
