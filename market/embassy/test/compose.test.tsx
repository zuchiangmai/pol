// @vitest-environment happy-dom
//
// 大使馆 as the device's page runs it (as apps/cli/test/samples.test.tsx runs
// the two samples): the page profile through the loader with the page's
// module table and its interface plugin in it; the app built as the workshop
// takes it, installed as pol's, run in its compartment. Installed with no
// network at all, its page opens on what this device holds; uninstalled, it
// is gone, and its interface row with it. The page is drawn at its address
// under the layout's frame, mounted as the page mounts it.
//
// The city is a stand-in for the kernel's that says the person is its
// coordinator. In the first test this device holds none of the city's records
// yet. In the second it holds the city's chain and card, signed by people a
// did:zu directory in memory knows (the only address that answers): 城的资料
// previews the search result from the card, a name typed in place shows in it
// before anything reaches the host, and uninstalled, it is gone.

import type { Server as HttpServer } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { listen } from "@pol/boot/http";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { cell, type Source } from "@pol/contract/source";
import { MemoryDirectory } from "@pol/devdir";
import { appId, type CityView, codeCid, type Listing, manifestOf } from "@pol/device";
import {
  bodyCid,
  type Cid,
  createGenesis,
  type Header,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { profiles } from "../../../apps/cli/src/profiles.ts";
import { buildApp } from "../../../scripts/build-market.ts";
import { ASK_TYPE, CARD_KEY, CARD_TYPE } from "../src/card.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const MARKET = join(import.meta.dirname, "..", "..");
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let page: App | undefined;
let silent: Server | undefined;
let directory: HttpServer | undefined;
const sockets = new Set<Socket>();

afterEach(async () => {
  await page?.dispose();
  vi.unstubAllGlobals();
  page = undefined;
  document.body.replaceChildren();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
  silent = undefined;
  directory?.closeAllConnections();
  await new Promise<void>((resolve) => (directory ? directory.close(() => resolve()) : resolve()));
  directory = undefined;
});

/** A host that takes the connection and never answers, as a stuck relay does. */
function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

/** The way out to the city's host goes nowhere: every request fails as a browser with no network fails it. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

/** The city, standing in for the kernel's: the one its row names (CITY when none), and the person on this device is its coordinator. */
class StandInCity extends Service {
  readonly [appSurface] = ["now", "refresh", "settled", "source"];
  readonly source: Source<CityView>;
  private readonly did: string;
  constructor(ctx: Context, config: { readonly city?: string } = {}) {
    super(ctx, "city");
    this.did = config.city ?? CITY;
    const c = cell<CityView>(this.now());
    this.source = { getSnapshot: () => c.getSnapshot(), subscribe: (fn) => c.subscribe(fn) };
    ctx.on("keys/loaded", () => c.set(this.now()));
  }
  now(): CityView {
    const me = this.ctx.get("keys")?.did();
    return {
      did: this.did,
      label: "测试城",
      me,
      resident: me !== undefined,
      roles: me === undefined ? [] : ["coordinator"],
      residents: me === undefined ? [] : [me],
      holders: { coordinator: me === undefined ? [] : [me], curator: [], inviter: [] },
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

/** The page's rows pointed at `nowhere`; the store checks signatures against `dir` when given, and the city is `city`. */
function layer(nowhere: string, { dir = nowhere, city = CITY }: { readonly dir?: string; readonly city?: string } = {}): Layer {
  return {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "insert", row: { id: "offline", name: "test-offline" } },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: dir, dev: true } },
      { op: "config", id: "places", config: { directory: nowhere, dev: true } },
      { op: "config", id: "city", config: { city, label: "测试城" } },
      // A set read for the first time answers from what is here at once: nothing will come from the host.
      { op: "config", id: "sync", config: { city, firstReadMs: 0 } },
    ],
  };
}

const MODULES = {
  ...deviceModules,
  "@pol/device/city": async () => StandInCity,
  "test-offline": async () => OFFLINE,
  ...pageModules,
};

/** The page, with nothing answering on the network and the person signed in. */
async function start(): Promise<App> {
  // No network at all: what does not go through ctx.link (the garden's names) fails as the browser's fetch would.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  page.ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  return page;
}

/** One app under market/, built as the workshop takes it and listed as pol's. */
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

/** The renderer mounted on a box in the body, as the page mounts it on <main id="app">. */
function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

test("大使馆 installed with no network: its page opens on what this device holds; uninstalled, it is gone", async () => {
  const { ctx, loader } = await start();
  const apps = ctx.get("apps");
  const embassy = await listing("embassy");
  await apps?.install(embassy, CITY, embassy.grants);
  await loader.await();
  expect(apps?.installed(embassy.id)?.error).toBeUndefined();
  expect(loader.store[`app-${embassy.id}-ui`]).toBeDefined();
  const ui = ctx.get("ui");
  await vi.waitFor(() => expect(ui?.has("embassy")).toBe(true));
  const box = mounted(ctx);
  // An installed app's page is at its short name.
  ctx.layout.go("/embassy");
  // The city's service says the person is its coordinator, and this device holds no record of it yet: the page shows
  // the workbench skeleton rather than tell them they run no city.
  await vi.waitFor(() => expect(box.querySelector(".ui-skel.ui-skel-workbench")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".v2bar h1")?.textContent).toBe("大使馆");

  await apps?.uninstall(embassy.id);
  await vi.waitFor(() => expect(box.querySelector(".em-frame")).toBeNull());
  expect(ui?.has("embassy")).toBe(false);
  expect(loader.store[`app-${embassy.id}-ui`]).toBeUndefined();
}, 30_000);

/** Someone the directory in memory knows: their DID and the key they sign with. */
async function person(dir: string): Promise<{ readonly did: string; readonly signer: Signer }> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(dir, did, op);
  return { did, signer };
}

test("城的资料 through the loader: the search result comes from the city's card, a name typed in place shows in it at once, and uninstalled, it is gone", async () => {
  // The one address that answers is a did:zu directory in memory, so the page's store can check who signed what.
  directory = await listen(new MemoryDirectory().handler, 0);
  const address = directory.address();
  if (typeof address !== "object" || address === null) throw new Error("no port");
  const dir = `http://127.0.0.1:${address.port}`;
  const city = await person(dir);
  const me = await person(dir);
  const online = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).startsWith(dir)
      ? online(input, init)
      : Promise.reject(new TypeError("Failed to fetch")),
  );
  page = await boot(profiles.page, [layer(await silentHost(), { dir, city: city.did })], { modules: MODULES });
  const { ctx, loader } = page;
  ctx.get("keys")?.load({ did: me.did, signer: me.signer });

  // What this device holds of the city, as a sync would have brought it: the person joined, the city let them in and
  // made them coordinator, and the city's card names it and says what it is.
  const store = ctx.get("store");
  let head: Cid | undefined;
  let n = 0;
  const signed = async (by: typeof me, type: string, body: ValueMap, more: { key?: string; acts?: Cid[] } = {}): Promise<Header> => {
    const header = await signRecord(
      {
        by: by.did,
        to: city.did,
        type,
        key: more.key ?? `k${n++}`,
        at: Date.now(),
        prev: type === ROLE_TYPE ? [...(head ? [head] : []), ...(more.acts ?? [])] : [],
        body: bodyCid(body),
      },
      by.signer,
    );
    expect(await store?.accept(header, body)).toBe("kept");
    if (type === ROLE_TYPE) head = recordCid(header);
    return header;
  };
  const join = await signed(me, ROLE_TYPE, { who: me.did, kind: "resident", ok: true });
  await signed(city, ROLE_TYPE, { who: me.did, kind: "resident", ok: true }, { acts: [recordCid(join)] });
  await signed(city, ROLE_TYPE, { who: me.did, kind: "coordinator", ok: true });
  await signed(city, CARD_TYPE, { name: "祖城", about: "做东西的人的城" }, { key: CARD_KEY });

  const apps = ctx.get("apps");
  const embassy = await listing("embassy");
  await apps?.install(embassy, city.did, embassy.grants);
  await loader.await();
  expect(apps?.installed(embassy.id)?.error).toBeUndefined();
  const box = mounted(ctx);
  ctx.layout.go(`/embassy/${city.did}/profile`);
  await vi.waitFor(() => expect(box.querySelector(".em-serp")).not.toBeNull(), { timeout: 10_000 });
  const said = (selector: string): string[] => [...box.querySelectorAll(selector)].map((x) => x.textContent ?? "");
  // The address is the page's own: the interface plugin's apply gives it, from where the page is.
  expect(said(".em-serp-site b, .em-serp-site i, .em-serp-title, .em-serp-desc")).toEqual([
    "祖城",
    location.origin,
    "祖城",
    "做东西的人的城",
  ]);

  // A new name typed in place: the coordinator's word for the card is kept here, unsent, and the preview shows it.
  const name = box.querySelector(".em-cname") as HTMLElement;
  name.textContent = "新祖城";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(said(".em-serp-title")).toEqual(["新祖城"]), { timeout: 5000 });
  expect(said(".em-serp-site b")).toEqual(["新祖城"]);
  expect(store?.pending().filter((e) => e.header.type === ASK_TYPE && e.header.by === me.did)).toHaveLength(1);

  await apps?.uninstall(embassy.id);
  await vi.waitFor(() => expect(box.querySelector(".em-serp-card")).toBeNull());
  expect(loader.store[`app-${embassy.id}-ui`]).toBeUndefined();
}, 30_000);
