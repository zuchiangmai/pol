// 出品's model end to end, both trees booted from their shipped profiles: the
// host (dev, operating an open city) and the device with 出品 and the workshop
// loaded through the loader. The tests drive the model 出品 provides
// (model.push), as its page does: a resident publishes an app file and the
// city's workshop lists it at once (the workshop's own page is the
// workshop's tests'); a new version, or the details alone, are
// published again; withdrawing takes it out of the workshop while devices
// that have it keep it; the city's takedown stops new versions; each refusal
// is made by the action itself. No signature asks in a dialog (zumind 0142);
// with the two types listed as sensitive again, the dialog says what 出品
// describes. With the city's host stopped, publishing still works, and the
// app says it is not sent yet.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import {
  appId,
  type Confirmer,
  type ConfirmRequest,
  LISTING_TYPE,
  type Listing,
  marketOf,
  parseListing,
  type RecordClient,
  readCity,
  TAKEDOWN_TYPE,
} from "@pol/device";
import {
  createGenesis,
  fromHex,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Push, PushModel } from "../src/model.ts";

// The page reads the person's words (@pol/ui/words); these tests read the source words, so the person reads Simplified Chinese.
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let dir: string;
let host: App;
let device: App;
let city: string;
let me: { did: string; signer: ReturnType<typeof secretKeySigner> };
let directory: string;
/** True once a test stopped the city's host itself. */
let hostDown = false;

/** Whether the device's layer lists 出品's two record types as sensitive again, so the dialog asks. */
let asking = false;

/** The person's dialog, in a test: it keeps what it was asked and answers `answer`. */
class Dialog extends Service implements Confirmer {
  static answer = true;
  static asked: ConfirmRequest[] = [];
  constructor(ctx: Context) {
    super(ctx, "confirm");
  }
  async confirm(request: ConfirmRequest): Promise<boolean> {
    Dialog.asked.push(request);
    return Dialog.answer;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function person(): Promise<{ did: string; signer: ReturnType<typeof secretKeySigner> }> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
}

/** Runs `fn` as a kernel-side plugin whose row grants it these record types. */
async function granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  await device.ctx.intercept("keys", { types }).plugin({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  return out;
}

const store = (): RecordClient => device.ctx.get("store") as RecordClient;

async function becomeResident(): Promise<void> {
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: me.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(me.did)).toBe(true));
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-push-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      ...(asking ? [{ op: "config" as const, id: "keys", config: { sensitive: ["cap/grant", "app/listing", "app/withdrawal"] } }] : []),
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
      {
        op: "config",
        id: "app-push",
        config: { city, label: "本城" },
      },
      {
        op: "config",
        id: "app-workshop",
        config: { city, label: "本城" },
      },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "@pol/app-push": () => import("../src/index.ts"),
      "@pol/app-workshop": () => import("@pol/app-workshop"),
    },
  });
  Dialog.answer = true;
  Dialog.asked = [];
  await device.ctx.plugin(Dialog);
  me = await person();
  device.ctx.get("keys")?.load(me);
  // A host and a device are started for every test: on CI's two workers that has taken more than the ten seconds a
  // hook gets by default (2026-11-26, twice in an hour, on changes that did not touch this package).
}, 60_000);

afterEach(async () => {
  await device.dispose();
  if (!hostDown) await host.dispose();
  hostDown = false;
  rmSync(dir, { recursive: true, force: true });
}, 60_000);

// ---- driving the model, as the page does ----

const model = (): PushModel => device.ctx.get("model.push") as PushModel;
/** Opens 出品, as its page does by listening to its source, and answers what it shows now. */
const now = (): Push => {
  stops.push(model().sources.push.subscribe(() => {}));
  return model().sources.push.getSnapshot();
};
let stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
});

/** Waits until what 出品 shows passes `ok`. */
async function until(ok: (push: Push) => boolean): Promise<Push> {
  await vi.waitFor(() => expect(ok(now())).toBe(true), { timeout: 4000 });
  return now();
}

const listings = async (): Promise<readonly Listing[]> =>
  marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state).listings;

const bundle = (inject: string[], grants: object): string =>
  `(require) => ({ inject: ${JSON.stringify(inject)}, grants: ${JSON.stringify(grants)}, apply(ctx) {} })`;

const MINUTES = bundle(["views", "svc.llm"], { data: { read: ["events/event", "minutes/note"], write: ["minutes/note"] } });
const DETAILS = {
  title: "会议纪要",
  summary: "录音转写，整理要点与待办。",
  category: "工具",
  version: "1.2.0",
  color: "blue",
  icon: "a-sheet",
};

async function publishMinutes(): Promise<string> {
  return model().publish({ ...DETAILS, name: "minutes", code: MINUTES });
}

// ---- the tests ----

test("someone who is not a resident is shown so, and publishing refuses them", async () => {
  const push = await until((p) => p.loaded);
  expect(push.resident).toBe(false);
  await expect(publishMinutes()).rejects.toThrow(`only residents of ${city} publish to its workshop`);
  expect(await store().query({ to: city, type: "app/*" })).toEqual([]);
});

test("an app file is read for what it needs; a file that is not a pol app has no manifest and is not published", async () => {
  await becomeResident();
  const code = await model().inspect({ name: "minutes-1.2.0.js", size: MINUTES.length, text: MINUTES });
  expect(code).toMatchObject({ file: "minutes-1.2.0.js", manifest: { services: ["llm"], grants: { data: { write: ["minutes/note"] } } } });
  const zip = await model().inspect({ name: "notes.zip", size: 3, text: "PK\u0003\u0004 not a bundle" });
  expect(zip.manifest).toBeUndefined();
  await expect(model().publish({ ...DETAILS, name: "notes", code: zip.text })).rejects.toThrow("this is not a pol app's code");
  // The city services loaded here are part of what is shown: llm is not.
  expect(now().services).not.toContain("llm");
});

test("publishing asks nothing in a dialog, and the city's workshop lists the app at once", async () => {
  await becomeResident();
  const id = await publishMinutes();
  expect(id).toBe(appId(me.did, "minutes"));
  expect(Dialog.asked).toEqual([]);

  const [listing] = await listings();
  expect(listing).toMatchObject({ name: "minutes", version: "1.2.0", services: ["llm"], publisher: me.did });
  expect(listing?.grants).toEqual({ data: { read: ["events/event", "minutes/note"], write: ["minutes/note"] } });

  const push = await until((p) => p.apps.length === 1);
  expect(push.apps[0]).toMatchObject({ id, name: "minutes", status: "published", latest: { version: "1.2.0" } });
});

test("between two changes the source is the same object, and a part that did not change keeps its reference", async () => {
  await becomeResident();
  await publishMinutes();
  const before = await until((p) => p.apps.length === 1 && !p.apps[0]?.pending);
  expect(model().sources.push.getSnapshot()).toBe(before);
  // A record of the city that changes nothing 出品 shows is read again, and the apps stay the same objects.
  await granted(["note/x"], (s) => s.write({ type: "note/x", key: "a", to: city, body: { a: 1 } }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(now().apps).toBe(before.apps);
});

test("a short name already used is refused by publishing", async () => {
  await becomeResident();
  await publishMinutes();
  await expect(publishMinutes()).rejects.toThrow("minutes is published already; publish a new version of it");
});

test("a short name that is one of the page's own addresses is refused, and nothing is written", async () => {
  await becomeResident();
  await expect(model().publish({ ...DETAILS, name: "settings", code: MINUTES })).rejects.toThrow(
    "settings is an address of the page's own",
  );
  expect(await store().query({ to: city, type: "app/*" })).toEqual([]);
});

test("a summary over the limit is refused by publishing", async () => {
  await becomeResident();
  await expect(model().publish({ ...DETAILS, summary: "录".repeat(41), name: "minutes", code: MINUTES })).rejects.toThrow(
    "a summary is at most 40 characters",
  );
  expect(await store().query({ to: city, type: "app/*" })).toEqual([]);
});

test("a new version is published once; a device that has the app follows it", async () => {
  await becomeResident();
  const id = await publishMinutes();
  await device.ctx.get("apps")?.install((await listings())[0] as Listing, city, {});

  const next = bundle(["views", "svc.llm", "svc.image"], {
    data: { read: ["events/event", "minutes/note", "recording/file"], write: ["minutes/note"] },
  });
  await model().release(id, { ...DETAILS, version: "1.3.0", notes: "纪要可配图", code: next });
  const app = (await until((p) => p.apps[0]?.latest.version === "1.3.0")).apps[0];
  expect(app?.versions.map((v) => [v.version, v.notes])).toEqual([
    ["1.3.0", "纪要可配图"],
    ["1.2.0", ""],
  ]);
  await expect(model().release(id, { ...DETAILS, version: "1.3.0", notes: "", code: MINUTES })).rejects.toThrow(
    "1.3.0 is published already",
  );

  // 1.3.0 asks for more than the person agreed to: 1.2.0 runs until they agree in the workshop (zumind 0108).
  await device.ctx.get("apps")?.follow(await listings());
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "1.2.0", waiting: { version: "1.3.0" } });
  await device.ctx.get("apps")?.update(id);
  expect(device.ctx.get("apps")?.installed(id)?.version).toBe("1.3.0");

  // The same code under a new picture and name: the device shows those, the app is the one that was running, and the shell hears of it.
  const [now] = await listings();
  let heard = 0;
  device.ctx.on("apps/changed", () => {
    heard += 1;
  });
  await device.ctx.get("apps")?.follow([{ ...(now as Listing), icon: "p-heroes", title: "纪要" }]);
  expect(heard).toBe(1);
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ icon: "p-heroes", title: "纪要", version: "1.3.0", error: undefined });
});

test("an app's name and category change without a new file: the version stays, and a device that has it shows the change", async () => {
  await becomeResident();
  const id = await publishMinutes();
  const [before] = await listings();
  // Installed with what it asks for, so a new listing of it is taken without asking again.
  await device.ctx.get("apps")?.install(before as Listing, city, (before as Listing).grants);

  await model().release(id, { ...DETAILS, title: "纪要", category: "活动", notes: "ignored" });
  await vi.waitFor(async () => expect((await listings())[0]?.title).toBe("纪要"));
  // The details alone keep what the version said of itself.
  expect((await listings())[0]).toMatchObject({
    category: "活动",
    version: "1.2.0",
    code: before?.code,
    summary: before?.summary,
    notes: "",
  });
  await device.ctx.get("apps")?.follow(await listings());
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ title: "纪要", version: "1.2.0" });
});

test("a new version keeps the current code unless another file is given", async () => {
  await becomeResident();
  const id = await publishMinutes();
  await model().release(id, { ...DETAILS, version: "1.2.1", notes: "改了简介", summary: "录音转写，整理要点。" });
  const [now] = await listings();
  expect(now).toMatchObject({ version: "1.2.1", summary: "录音转写，整理要点。", code: MINUTES, notes: "改了简介" });
});

test("a listing's icon is one of the page's icons or one of its pictures; anything else is the plain sheet", () => {
  const listing = (icon: string): string | undefined =>
    parseListing({
      cid: { toString: () => "c" },
      header: { type: LISTING_TYPE, key: "a", by: "did:zu:x", at: 1n },
      body: { name: "a", title: "A", summary: "", version: "1", code: "", grants: {}, icon },
    } as unknown as Parameters<typeof parseListing>[0])?.icon;
  expect(listing("a-quote")).toBe("a-quote");
  expect(listing("p-heroes")).toBe("p-heroes");
  expect(listing("p-nothing")).toBe("a-sheet");
  expect(listing('p-heroes"/><script>')).toBe("a-sheet");
});

test("withdrawing takes the app out of the workshop; devices that have it keep it; putting it back shows it again", async () => {
  await becomeResident();
  const id = await publishMinutes();
  const market = async () => marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state);
  await device.ctx.get("apps")?.install((await market()).listings[0] as Listing, city, {});

  await model().withdraw(id, true);
  await until((p) => p.apps[0]?.status === "withdrawn");
  expect(Dialog.asked).toEqual([]);
  expect((await market()).listings).toEqual([]);
  expect((await market()).withdrawn.has(id)).toBe(true);
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "1.2.0", enabled: true });
  await expect(model().release(id, { ...DETAILS, version: "1.3.0", notes: "" })).rejects.toThrow("minutes is withdrawn");

  await model().withdraw(id, false);
  await until((p) => p.apps[0]?.status === "published");
  expect((await market()).listings.map((l) => l.id)).toEqual([id]);
});

test("an app the city took down shows so, and takes no new version", async () => {
  await becomeResident();
  const id = await publishMinutes();
  // The city takes it down, signed with its own key (marketOf: the city or a coordinator in office).
  const keys = JSON.parse(readFileSync(join(dir, "city.json"), "utf8")) as { did: string; secret: string };
  device.ctx.get("keys")?.load({ did: keys.did, signer: secretKeySigner(fromHex(keys.secret)) });
  await granted([TAKEDOWN_TYPE], (s) => s.write({ type: TAKEDOWN_TYPE, key: id, to: city, body: { app: id, ok: true } }));
  device.ctx.get("keys")?.load(me);

  await until((p) => p.apps[0]?.status === "takenDown");
  await expect(model().release(id, { ...DETAILS, version: "1.3.0", notes: "" })).rejects.toThrow(`${city} took minutes down`);
  await expect(model().withdraw(id, true)).rejects.toThrow(`${city} took minutes down`);
});

test("unloading 出品's row takes its model away", async () => {
  expect(device.ctx.get("model.push")).toBeDefined();
  device.loader.remove("app-push");
  await device.loader.await();
  expect(device.ctx.get("model.push")).toBeUndefined();
});

test("with the city's host stopped, an app is published on this device and says it is not sent yet", async () => {
  await becomeResident();
  await until((p) => p.resident);
  await host.dispose();
  hostDown = true;
  const id = await publishMinutes();
  const push = await until((p) => p.apps.length === 1);
  expect(push.apps[0]).toMatchObject({ id, status: "published", pending: true });
  expect(await store().query({ to: city, type: LISTING_TYPE })).toMatchObject([{ pending: true }]);
  await model().withdraw(id, true);
  expect((await until((p) => p.apps[0]?.status === "withdrawn")).apps[0]?.pending).toBe(true);
});

describe("on a device whose layer lists 出品's two record types as sensitive again", () => {
  beforeAll(() => {
    asking = true;
  });
  afterAll(() => {
    asking = false;
  });

  test("publishing asks in the kernel's dialog, with what 出品 says of the record being signed", async () => {
    await becomeResident();
    await publishMinutes();
    const asked = Dialog.asked.filter((x) => x.plugin === "app-push");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ plugin: "app-push", record: { type: "app/listing", key: "minutes" } });
    expect(asked[0]?.prompt).toMatchObject({ title: "发布会议纪要", yes: "签名并发布" });
  });

  test("when the person says no, nothing is written", async () => {
    await becomeResident();
    Dialog.answer = false;
    await expect(publishMinutes()).rejects.toThrow("did not confirm app/listing");
    expect(await store().query({ to: city, type: "app/listing" })).toEqual([]);
  });

  test("withdrawing asks too, saying what it does", async () => {
    await becomeResident();
    const id = await publishMinutes();
    await model().withdraw(id, true);
    expect(Dialog.asked.at(-1)).toMatchObject({ record: { type: "app/withdrawal" }, prompt: { yes: "签名并撤下" } });
  });
});
