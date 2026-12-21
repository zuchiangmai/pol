import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type ActionOutcome, unwrapOutcome } from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { cell, type Source } from "@pol/contract/source";
import { appId, type CityView, codeCid, type Listing, manifestOf } from "@pol/device";
import { profiles } from "@pol/profiles";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, beforeAll, expect, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";

export const APPS = ["poap", "live", "archive", "zutalk", "curate", "spaces", "sola", "plaza", "echo", "post", "podcast"] as const;
export type EventMatrixApp = (typeof APPS)[number];

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const HOUR = 3_600_000;
const CAPABILITIES = ["live"] as const;
const listings = new Map<string, Listing>();

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

class StandInCity extends Service {
  readonly [appSurface] = ["now", "refresh", "settled", "source"];
  readonly source: Source<CityView>;
  constructor(ctx: Context) {
    super(ctx, "city");
    const c = cell<CityView>(this.now());
    this.source = { getSnapshot: () => c.getSnapshot(), subscribe: (fn) => c.subscribe(fn) };
    ctx.on("keys/loaded", () => c.set(this.now()));
  }
  now(): CityView {
    const me = this.ctx.get("keys")?.did();
    return {
      did: CITY,
      label: "测试城",
      me,
      resident: me !== undefined,
      roles: me === undefined ? [] : ["coordinator", "curator"],
      residents: me === undefined ? [] : [me],
      holders: { coordinator: me === undefined ? [] : [me], curator: me === undefined ? [] : [me], inviter: [] },
      terms: [],
      loaded: true,
    };
  }
  async refresh(): Promise<CityView> {
    return this.now();
  }
  async settled(): Promise<CityView> {
    return this.now();
  }
}

function layer(nowhere: string): Layer {
  return {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "insert", row: { id: "offline", name: "test-offline" } },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true } },
      { op: "config", id: "places", config: { directory: nowhere, dev: true } },
      { op: "config", id: "city", config: { city: CITY, label: "测试城" } },
      { op: "config", id: "ui-city", config: { city: CITY, label: "测试城" } },
      { op: "config", id: "sync", config: { city: CITY, firstReadMs: 0 } },
    ],
  };
}

const MODULES = {
  ...deviceModules,
  "@pol/device/city": async () => StandInCity,
  "test-offline": async () => OFFLINE,
  ...pageModules,
};

async function start(): Promise<App> {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  page.ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  return page;
}

async function listing(name: string): Promise<Listing> {
  const built = await buildApp(join(MARKET, name));
  const manifest = manifestOf(built.code);
  return {
    id: appId("pol", built.name),
    cid: codeCid(built.code),
    publisher: "pol",
    name: built.name,
    title: built.title,
    summary: built.summary,
    version: built.version,
    notes: "",
    code: built.code,
    grants: manifest.grants,
    services: [],
    category: built.category,
    icon: built.icon,
    color: built.color,
    for: [],
    desk: built.desk,
    at: 0,
  };
}

function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

interface Events {
  readonly commands: {
    readonly create: {
      run(args: {
        readonly title: string;
        readonly start: number;
        readonly end: number;
        readonly place: string;
      }): Promise<ActionOutcome<{ readonly id: string }>>;
    };
    readonly setCapability: {
      run(args: { readonly event: string; readonly capability: string; readonly enabled: boolean }): Promise<ActionOutcome<unknown>>;
    };
  };
}
const isEvents = (x: unknown): x is Events => typeof x === "object" && x !== null && "commands" in x;

const ROWS_OF: Readonly<Partial<Record<EventMatrixApp, string>>> = {
  archive: " arc-",
  live: " lv-",
  poap: " poap-",
  zutalk: " zt-",
  post: "events.next row-link",
};

const HIDDEN_WHEN_EMPTY = [
  "ev-banner",
  "ev-strip",
  "ev-recap",
  "ev-duties",
  "ev-promote-slot",
  "ev-more-slot",
  "ev-new-slot",
  "ev-cap-tools",
  "ev-more-probe",
];

const anchor = (el: Element): boolean => el.hasAttribute("data-slot") && el.childElementCount === 0;

function emptyHosts(box: ParentNode): string[] {
  const out: string[] = [];
  for (const slot of box.querySelectorAll('[data-slot^="events."]')) {
    const host = slot.parentElement;
    if (slot.childElementCount > 0 || host === null || host.hasAttribute("data-slot")) continue;
    if (![...host.children].every(anchor)) continue;
    if (!HIDDEN_WHEN_EMPTY.some((name) => host.classList.contains(name))) out.push(`${host.className} > ${slot.getAttribute("data-slot")}`);
  }
  return out;
}

const PAGE_OF: readonly (readonly [RegExp, string])[] = [
  [/\/manage/, ".ev-manage"],
  [/^\/events\/new$/, ".ev-create"],
  [/^\/events\/[^/]+$/, ".ev-pub"],
  [/^\/events$/, ".ev-list"],
];

async function visit(ctx: Context, box: HTMLElement, path: string): Promise<void> {
  ctx.layout.go(path);
  const mark = PAGE_OF.find(([re]) => re.test(path))?.[1] ?? ".ev";
  await vi.waitFor(() => expect(box.querySelector(`.pol-page ${mark}`), path).not.toBeNull(), { timeout: 8000 });
  await new Promise((resolve) => setTimeout(resolve, 60));
}

async function installAll(ctx: Context, names: readonly string[]): Promise<void> {
  const apps = ctx.get("apps");
  for (const name of names) {
    const l = listings.get(name);
    if (l === undefined) throw new Error(`no listing for ${name}`);
    await apps?.install(l, CITY, l.grants);
    await apps?.activate(l.id);
  }
}

export function registerEventsMatrixLifecycle(): void {
  beforeAll(async () => {
    const entries = await Promise.all(["events", ...APPS].map(async (name) => [name, await listing(name)] as const));
    for (const [name, item] of entries) listings.set(name, item);
  }, 180_000);

  afterEach(async () => {
    await page?.dispose();
    vi.unstubAllGlobals();
    page = undefined;
    document.body.replaceChildren();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
    silent = undefined;
  });
}

export async function verifyEventsMatrixSlice(slice: readonly EventMatrixApp[]): Promise<void> {
  const { ctx, loader } = await start();
  await loader.await();
  const errors = vi.spyOn(console, "error");
  const apps = ctx.get("apps");
  await installAll(ctx, ["events", ...APPS]);
  await loader.await();
  for (const name of ["events", ...APPS]) expect(apps?.installed(appId("pol", name))?.error, name).toBeUndefined();
  const model = ctx.get("model.events");
  if (!isEvents(model)) throw new Error("no events model");
  const now = Date.now();
  const ids: Record<string, string> = {};
  for (const [phase, startMs, endMs] of [
    ["before", now + 2 * HOUR, now + 4 * HOUR],
    ["day", now - HOUR, now + HOUR],
    ["after", now - 4 * HOUR, now - 2 * HOUR],
  ] as const) {
    const { id } = await unwrapOutcome(model.commands.create.run({ title: `读书会 ${phase}`, start: startMs, end: endMs, place: "天台" }));
    for (const capability of CAPABILITIES) {
      await unwrapOutcome(model.commands.setCapability.run({ event: id, capability, enabled: true }));
    }
    ids[phase] = id;
  }
  const paths = [
    "/events",
    "/events/new",
    ...Object.entries(ids).flatMap(([phase, id]) => [
      `/events/${id}`,
      `/events/${id}/manage`,
      `/events/${id}/manage/overview`,
      ...(phase === "day" ? [`/events/${id}/manage/live`] : []),
      `/events/${id}/manage/guests`,
      `/events/${id}/manage/settings`,
    ]),
  ];
  const box = mounted(ctx);
  const rows = new Set<string>();
  for (const gone of [undefined, ...slice]) {
    if (gone !== undefined) {
      await apps?.uninstall(appId("pol", gone));
      await loader.await();
      expect(apps?.installed(appId("pol", gone)), gone).toBeUndefined();
    }
    for (const path of paths) {
      await visit(ctx, box, path);
      const at = `${gone ?? "all"} ${path}`;
      expect(apps?.installed(appId("pol", "events"))?.error, at).toBeUndefined();
      expect(box.querySelectorAll("[data-slot-error]"), at).toHaveLength(0);
      expect(emptyHosts(box), at).toEqual([]);
      for (const slot of box.querySelectorAll('[data-slot^="events."]')) {
        const key = slot.getAttribute("data-slot") ?? "";
        for (const c of slot.children) rows.add(`${gone ?? "all"} ${key} ${c.className}`);
      }
    }
    if (gone !== undefined) {
      await installAll(ctx, [gone]);
      await loader.await();
    }
  }
  const drawn = (state: string): string[] =>
    [...rows]
      .filter((row) => row.startsWith(`${state} `))
      .map((row) => row.slice(state.length + 1))
      .sort();
  expect(drawn("all")).toEqual([
    "events.next row-link",
    "events.person ev-who ev-who-link",
    "events.recap arc-mat wide",
    "events.strip arc-mat",
    "events.strip lv-pill",
    "events.toolbox zt-tool",
  ]);
  for (const gone of slice) {
    const own = ROWS_OF[gone];
    expect(drawn(gone), gone).toEqual(drawn("all").filter((row) => own === undefined || !row.includes(own)));
  }
  const said = errors.mock.calls.map((c) => c.map(String).join(" ")).filter((m) => !m.includes("not configured to support act"));
  expect(said).toEqual([]);
  errors.mockRestore();
}
