// @vitest-environment happy-dom

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, get } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { authorize, DidResolver, loginRequest, publicKeyOf, secretKeySigner, toMultikey } from "@pol/zu";
import type { Context } from "cordis";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { standardSources } from "../../../ui/src/standard.ts";
import type { UiIdentityService } from "../src/index.ts";

const apps: App[] = [];
let host: ChildProcess | undefined;
let host2: ChildProcess | undefined;
let dir = "";
let directory = "";
let origin = "";
let origin2 = "";
let city = "";
let city2 = "";
let n = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

function cityAt(at: string): Promise<{ did?: string } | undefined> {
  return new Promise((resolve) => {
    get(`${at}/.well-known/pol-city`, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolve(res.statusCode === 200 ? (JSON.parse(body) as { did?: string }) : undefined));
    }).on("error", () => resolve(undefined));
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-identity-"));
  const [dirPort, at, at2] = [await freePort(), await freePort(), await freePort()];
  directory = `http://127.0.0.1:${dirPort}`;
  origin = `http://127.0.0.1:${at}`;
  origin2 = `http://127.0.0.1:${at2}`;
  const patch = join(dir, "layer.json");
  writeFileSync(
    patch,
    JSON.stringify({
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: at, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "auth", config: { loginPage: `${origin}/login` } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, name: "测试城", admit: "open" },
        },
      ],
    }),
  );
  const dir2 = mkdtempSync(join(dir, "city2-"));
  const patch2 = join(dir2, "layer.json");
  writeFileSync(
    patch2,
    JSON.stringify({
      source: "test-city2",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "disabled", id: "devdir", disabled: true },
        { op: "config", id: "http", config: { port: at2, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "auth", config: { loginPage: `${origin2}/login` } },
        { op: "config", id: "did", config: { data: dir2, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir2 } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir2, "city.json"), create: true, endpoint: origin2, name: "第二城", admit: "open" },
        },
      ],
    }),
  );
  const root = join(import.meta.dirname, "..", "..", "..", "..");
  host = spawn(process.execPath, [join(root, "apps/cli/src/main.ts"), "--profile", "dev", "--patch", patch], {
    cwd: root,
    stdio: "ignore",
  });
  await vi.waitFor(
    async () => {
      const said = await cityAt(origin);
      if (!said?.did) throw new Error("the host is not up yet");
      city = said.did;
    },
    { timeout: 30_000, interval: 200 },
  );
  host2 = spawn(process.execPath, [join(root, "apps/cli/src/main.ts"), "--profile", "dev", "--patch", patch2], {
    cwd: root,
    stdio: "ignore",
  });
  await vi.waitFor(
    async () => {
      const said = await cityAt(origin2);
      if (!said?.did) throw new Error("the second host is not up yet");
      city2 = said.did;
    },
    { timeout: 30_000, interval: 200 },
  );
}, 50_000);

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  for (const app of apps.reverse()) await app.dispose();
  host2?.kill();
  host?.kill();
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

const MODULES = {
  ...deviceModules,
  ...pageModules,
  "@pol/app-services": () => import("@pol/app-services"),
  "@pol/app-log": () => import("@pol/app-log"),
  "@pol/app-hall": () => import("@pol/app-hall"),
  "@pol/app-workshop": () => import("@pol/app-workshop"),
  "@pol/app-push": () => import("@pol/app-push"),
  "@pol/app-passport": () => import("@pol/app-passport"),
  "@pol/garden/device": () => import("@pol/garden/device"),
  "@pol/upgrade/device": () => import("@pol/upgrade/device"),
};

async function device(
  at = origin,
  dirAt = directory,
  cityDid = city,
  devMode = false,
): Promise<{ app: App; ctx: Context; identity: () => UiIdentityService }> {
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "config", id: "host", config: { origin: at, city: cityDid } },
      { op: "config", id: "link", config: { origin: at } },
      { op: "config", id: "store", config: { directory: dirAt, dev: true, keep: "memory", name: `identity-${n++}` } },
      { op: "config", id: "city", config: { city: cityDid, label: "测试城" } },
      { op: "config", id: "garden", config: { origin: at, city: cityDid, label: "测试城" } },
      { op: "config", id: "places", config: { home: cityDid, current: cityDid, directory: dirAt, dev: true } },
      { op: "config", id: "app-workshop", config: { catalog: `${at}/market/index.json`, followAfterMs: 0 } },
      { op: "config", id: "ui-city", config: { city: cityDid, own: cityDid, host: at, label: "测试城" } },
      { op: "config", id: "ui-identity", config: { directory: dirAt, dev: devMode, host: at } },
    ],
  };
  const app = await boot(profiles.page, [layer], { modules: MODULES });
  apps.push(app);
  return { app, ctx: app.ctx, identity: () => app.ctx.uiIdentity };
}

test("a new identity: registered, named in the city, its recovery key saved; the device is at its desktop", async () => {
  const { ctx, identity } = await device();
  const me = identity();
  expect(await me.create.check("lin")).toBe("free");
  expect(await me.create.make("lin")).toBe("/new/key");
  const person = me.person.person.getSnapshot();
  expect(person).toMatchObject({ name: "lin", recovery: "unsaved" });
  const did = person?.did as string;
  expect(await new DidResolver({ directory, refreshMs: 0, ttlMs: 0 }).isCurrentKey(did, person?.publicKey as string)).toBe(true);
  expect(ctx.get("keys")?.did()).toBe(did);
  expect(await ctx.get("garden")?.find("lin")).toBe(did);
  const key = me.person.recoveryKey() as string;
  expect(await me.person.confirm(key.slice(-6))).toBe("no-match");
  expect(await me.person.confirm(key)).toBe("saved");
  expect(me.person.recoveryKey()).toBe(key);
  expect(me.person.person.getSnapshot()).toMatchObject({ recovery: "kept", due: false });
  ctx.layout.go("/");
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe("shell.home");
  const other = await device();
  expect(await other.identity().create.check("lin")).toBe("taken");
}, 30_000);

test("logging in with the recovery key on another device appends the second device's key while keeping the first device active", async () => {
  const first = await device();
  await first.identity().create.make("ann");
  const key = first.identity().person.recoveryKey() as string;
  const did = first.identity().person.person.getSnapshot()?.did as string;
  const firstKey = first.identity().person.person.getSnapshot()?.publicKey as string;

  const second = await device();
  expect(second.identity().recover.check("ann", key)).toBeUndefined();
  await second.identity().recover.recover("ann", key);
  const now = second.identity().person.person.getSnapshot();
  expect(now?.did).toBe(did);
  expect(now?.recovery).toBe("elsewhere");
  expect(second.ctx.get("keys")?.did()).toBe(did);
  const resolver = new DidResolver({ directory, refreshMs: 0, ttlMs: 0 });
  expect(await resolver.isCurrentKey(did, now?.publicKey as string)).toBe(true);
  expect(await resolver.isCurrentKey(did, firstKey)).toBe(true);
}, 30_000);

test("two devices: the new one shows a code, the other reads it, both say the same number, and the new one takes the identity", async () => {
  const holder = await device();
  await holder.identity().create.make("bo");
  const did = holder.identity().person.person.getSnapshot()?.did as string;

  const fresh = await device();
  const receiving = fresh.identity().receiver;
  const stop = receiving.start();
  await vi.waitFor(() => expect(receiving.receiving.getSnapshot().step).toBe("code"));
  const shown = receiving.receiving.getSnapshot();
  if (shown.step !== "code") throw new Error("no code");

  const giving = holder.identity().giver;
  const left = giving.start(shown.url);
  await vi.waitFor(() => expect(giving.giving.getSnapshot().step).toBe("confirm"));
  expect(giving.giving.getSnapshot()).toMatchObject({ name: "bo", city: "测试城" });
  await giving.allow();
  const sent = giving.giving.getSnapshot();
  if (sent.step !== "sent") throw new Error(`not sent: ${JSON.stringify(sent)}`);

  await vi.waitFor(() => expect(receiving.receiving.getSnapshot().step).toBe("compare"), { timeout: 10_000 });
  expect(receiving.receiving.getSnapshot()).toMatchObject({ number: sent.number, did });
  const kit = standardSources(fresh.ctx);
  const heard = vi.fn();
  kit.me.subscribe(heard);
  kit.apps.subscribe(() => {});
  expect(kit.me.getSnapshot().did).toBeUndefined();
  expect(await receiving.yes()).toBe(true);
  expect(heard).toHaveBeenCalled();
  expect(kit.me.getSnapshot().did).toBe(did);
  await vi.waitFor(() => expect(kit.apps.getSnapshot()).toEqual(standardSources(fresh.ctx).apps.getSnapshot()));
  expect(fresh.identity().person.person.getSnapshot()?.did).toBe(did);
  expect(fresh.ctx.get("keys")?.did()).toBe(did);
  const held = await fresh.identity().load();
  expect(toMultikey(publicKeyOf(held?.secret as Uint8Array))).toBe(holder.identity().person.person.getSnapshot()?.publicKey);
  left();
  stop();
}, 30_000);

test("signing out needs no recovery key, returns to a clean visitor view while keeping the account in the keyring, and supports switching across multiple accounts", async () => {
  const { ctx, identity } = await device();
  const me = identity();
  await me.create.make("dee");
  const deeDid = me.person.person.getSnapshot()?.did as string;
  const reload = vi.spyOn(globalThis.location, "reload").mockImplementation(() => {});
  try {
    expect(await me.person.signOut()).toBeUndefined();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(await me.load()).toBeUndefined();
    expect(me.person.person.getSnapshot()).toBeUndefined();
    expect(me.person.accounts.getSnapshot().map((a) => [a.did, a.current])).toEqual([[deeDid, false]]);
    expect(ctx.layout.panelInfo.getSnapshot().path).toBe("/");

    await me.create.make("kai", undefined, true);
    const kaiDid = me.person.person.getSnapshot()?.did as string;
    expect(kaiDid).not.toBe(deeDid);
    expect(me.person.accounts.getSnapshot().map((a) => a.did)).toEqual([kaiDid, deeDid]);

    expect(await me.person.switchAccount(deeDid)).toBe(true);
    expect(me.person.person.getSnapshot()?.did).toBe(deeDid);

    expect(await me.person.confirm(me.person.recoveryKey() as string)).toBe("saved");
    expect(await me.person.removeAccount()).toBeUndefined();
    expect(me.person.person.getSnapshot()).toBeUndefined();
    expect(me.person.accounts.getSnapshot().map((a) => a.did)).toEqual([kaiDid]);
  } finally {
    reload.mockRestore();
  }
}, 30_000);

test("with no network a new identity says the city cannot be asked, and nothing is made", async () => {
  const nowhere = `http://127.0.0.1:${await freePort()}`;
  const { identity } = await device(nowhere, nowhere);
  expect(await identity().create.check("cy")).toBe("unknown");
  await expect(identity().create.make("cy")).rejects.toMatchObject({ made: false });
  expect(await identity().load()).toBeUndefined();
  expect(identity().person.person.getSnapshot()).toBeUndefined();
}, 30_000);

test("the row unloaded: its pages and their addresses are gone", async () => {
  const { app, ctx } = await device();
  expect(ctx.layout.pages().some((p) => p.key === "shell.new")).toBe(true);
  expect(ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "shell.receive")).toBe(true);
  await app.loader.update("ui-identity", { disabled: true });
  await vi.waitFor(() => expect(ctx.layout.pages().some((p) => p.key === "shell.new")).toBe(false));
  expect(ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "shell.receive")).toBe(false);
}, 30_000);

test("profile editing under page sandbox grants: nickname, uploaded avatar, and handle change propagate to names and release old handle", async () => {
  const { ctx, identity } = await device();
  const me = identity();
  await me.create.make("ren");
  const did = me.person.person.getSnapshot()?.did as string;

  await me.profile.saveNickname("林夏");
  expect(me.person.person.getSnapshot()).toMatchObject({ name: "ren", nickname: "林夏" });
  await vi.waitFor(() => {
    expect(ctx.names?.of(did)).toBe("林夏");
    expect(ctx.names?.nickname(did)).toBe("林夏");
  });

  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  await me.profile.saveAvatar(pngBytes, "image/png");
  expect(me.person.person.getSnapshot()?.avatar).toMatchObject({ file: { mime: "image/png", size: 8 } });
  await vi.waitFor(() => expect(ctx.names?.avatar(did)).toMatchObject({ file: { mime: "image/png", size: 8 } }));

  expect(await me.profile.checkHandle("renxia")).toBe("free");
  await me.profile.saveHandle("renxia");
  expect(me.person.person.getSnapshot()).toMatchObject({ name: "renxia", nickname: "林夏" });
  expect(await ctx.get("garden")?.find("renxia")).toBe(did);
  expect(await ctx.get("garden")?.find("ren")).toBeUndefined();

  const other = await device();
  expect(await other.identity().create.check("ren")).toBe("free");
  expect(await other.identity().create.check("renxia")).toBe("taken");

  await me.profile.clearAvatar();
  expect(me.person.person.getSnapshot()?.avatar).toBeNull();
  await vi.waitFor(() => expect(ctx.names?.avatar(did)).toBeUndefined());
}, 30_000);

test("end-to-end multi-device E2EE across real dev process: private tables, age encrypted blobs, vault rotation, recovery-append, QR handover, and host 401/403 isolation", async () => {
  const noteSpec = { type: "note/item", reach: "self" } as const;
  const mac = await device();
  await mac.identity().create.make("mia");
  const recoveryKey = mac.identity().person.recoveryKey() as string;
  const miaDid = mac.identity().person.person.getSnapshot()?.did as string;
  const macPub = mac.identity().person.person.getSnapshot()?.publicKey as string;

  await mac.ctx.pod.put(noteSpec, { key: "m1", body: { title: "Draft on Mac (kv=1)" } });
  const rawAttachment = new Uint8Array(72_000);
  for (let i = 0; i < rawAttachment.length; i++) rawAttachment[i] = (i * 29 + 5) & 0xff;
  const sealedMeta = await mac.ctx.pod.sealPrivateFile({
    slot: "file:m1",
    name: "architecture.pdf",
    mime: "application/pdf",
    bytes: rawAttachment,
  });
  expect(sealedMeta.size).toBe(rawAttachment.length);

  const rotated = await mac.ctx.pod.rotateVault();
  expect(rotated.currentKv).toBe(2);
  await mac.ctx.pod.put(noteSpec, { key: "m2", body: { title: "After rotation on Mac (kv=2)" } });
  await mac.ctx.sync.now();

  const iphone = await device();
  await iphone.identity().recover.recover("mia", recoveryKey);
  const iphonePub = iphone.identity().person.person.getSnapshot()?.publicKey as string;
  expect(iphonePub).not.toBe(macPub);

  const resolver = new DidResolver({ directory, refreshMs: 0, ttlMs: 0 });
  expect(await resolver.isCurrentKey(miaDid, macPub)).toBe(true);
  expect(await resolver.isCurrentKey(miaDid, iphonePub)).toBe(true);

  await vi.waitFor(
    async () => {
      const rows = await iphone.ctx.pod.query(noteSpec);
      const titles = new Map(rows.map((r) => [r.key, r.body.title]));
      expect(titles.get("m1")).toBe("Draft on Mac (kv=1)");
      expect(titles.get("m2")).toBe("After rotation on Mac (kv=2)");
    },
    { timeout: 10_000 },
  );
  expect(iphone.ctx.keys.kv()).toBe(2);

  const openedFile = await iphone.ctx.pod.openPrivateFile("file:m1");
  expect(openedFile?.name).toBe("architecture.pdf");
  expect(openedFile?.bytes).toEqual(rawAttachment);

  await iphone.ctx.pod.put(noteSpec, { key: "m3", body: { title: "Reply from recovered iPhone" } });
  await iphone.ctx.sync.now();
  await vi.waitFor(
    async () => {
      await mac.ctx.sync.now();
      const macRows = await mac.ctx.pod.query(noteSpec);
      expect(macRows.find((r) => r.key === "m3")?.body.title).toBe("Reply from recovered iPhone");
    },
    { timeout: 10_000 },
  );

  const ipad = await device();
  const stopReceive = ipad.identity().receiver.start();
  await vi.waitFor(() => expect(ipad.identity().receiver.receiving.getSnapshot().step).toBe("code"));
  const codeSnap = ipad.identity().receiver.receiving.getSnapshot();
  if (codeSnap.step !== "code") throw new Error("expected login code");

  const stopGive = iphone.identity().giver.start(codeSnap.url);
  await vi.waitFor(() => expect(iphone.identity().giver.giving.getSnapshot().step).toBe("confirm"));
  await iphone.identity().giver.allow();
  await vi.waitFor(() => expect(ipad.identity().receiver.receiving.getSnapshot().step).toBe("compare"), { timeout: 10_000 });
  expect(await ipad.identity().receiver.yes()).toBe(true);

  await vi.waitFor(
    async () => {
      const ipadRows = await ipad.ctx.pod.query(noteSpec);
      expect(ipadRows.map((r) => r.key).sort()).toEqual(["m1", "m2", "m3"]);
    },
    { timeout: 10_000 },
  );
  stopGive();
  stopReceive();

  const zoe = await device();
  await zoe.identity().create.make("zoe");
  const zoeHeld = await zoe.identity().load();
  if (!zoeHeld) throw new Error("missing zoe keys");

  const meBoxUrl = `${origin}/.well-known/zu-recs?by=${encodeURIComponent(miaDid)}&type=${encodeURIComponent("me/box")}`;
  const unauthRes = await fetch(meBoxUrl);
  expect(unauthRes.status).toBe(401);

  const zoeAuth = await authorize(zoeHeld.did, meBoxUrl, secretKeySigner(zoeHeld.secret));
  const forbiddenRes = await fetch(meBoxUrl, { headers: { authorization: zoeAuth } });
  expect(forbiddenRes.status).toBe(403);
}, 45_000);

test("same-device cross-city /login across two live Pol cities: blocks impostor site against PLC and syncs full VaultKeyring + private E2EE notes to verified City 2", async () => {
  const noteSpec = { type: "note/item", reach: "self" } as const;
  const city1Browser = await device(origin, directory, city, true);
  await city1Browser.identity().create.make("noa");
  const noaDid = city1Browser.identity().person.person.getSnapshot()?.did as string;
  await city1Browser.ctx.pod.put(noteSpec, { key: "k1", body: { title: "Private note before rotation" } });
  await city1Browser.ctx.pod.rotateVault();
  await city1Browser.ctx.pod.put(noteSpec, { key: "k2", body: { title: "Private note after rotation" } });
  await city1Browser.ctx.sync.now();

  const roguePort = await freePort();
  const rogueOrigin = `http://127.0.0.1:${roguePort}`;
  const rogueServer = createHttpServer((req, res) => {
    if (req.url === "/.well-known/pol-city") {
      res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
      res.end(JSON.stringify({ did: city2, name: "冒充第二城" }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => rogueServer.listen(roguePort, "127.0.0.1", () => resolve()));

  try {
    const rogueOpener = { postMessage: vi.fn() };
    vi.stubGlobal("opener", rogueOpener);
    vi.stubGlobal("close", () => {});
    const stopRogue = city1Browser.identity().sameGiver.start();
    await vi.waitFor(() => expect(city1Browser.identity().sameGiver.asked.getSnapshot().step).toBe("waiting"));
    window.dispatchEvent(new MessageEvent("message", { data: loginRequest(), origin: rogueOrigin, source: rogueOpener as never }));
    await vi.waitFor(() =>
      expect(city1Browser.identity().sameGiver.asked.getSnapshot()).toEqual({
        step: "refused",
        origin: rogueOrigin,
        why: "unverified",
      }),
    );
    await city1Browser.identity().sameGiver.give();
    expect(rogueOpener.postMessage).toHaveBeenCalledTimes(1);
    stopRogue();

    const city2Browser = await device(origin2, directory, city2, true);
    const stopReceiver = city2Browser.identity().sameReceiver.start();
    await city2Browser.identity().sameReceiver.find(origin);
    expect(city2Browser.identity().sameReceiver.state.getSnapshot()).toMatchObject({
      step: "ready",
      city: { did: city, origin, name: "测试城" },
      loginUrl: `${origin}/login`,
    });

    let stopGiver: (() => void) | undefined;
    const popupProxy = {
      closed: false,
      postMessage: (data: unknown, targetOrigin: string) => {
        if (targetOrigin === origin) {
          window.dispatchEvent(new MessageEvent("message", { data, origin: origin2, source: openerProxy as never }));
        }
      },
    };
    const openerProxy = {
      postMessage: (data: unknown, targetOrigin: string) => {
        if (targetOrigin === "*" || targetOrigin === origin2) {
          window.dispatchEvent(new MessageEvent("message", { data, origin, source: popupProxy as never }));
        }
      },
    };
    vi.stubGlobal("opener", openerProxy);
    vi.stubGlobal("close", () => {
      popupProxy.closed = true;
    });
    vi.stubGlobal("open", () => {
      stopGiver = city1Browser.identity().sameGiver.start();
      return popupProxy;
    });

    city2Browser.identity().sameReceiver.open();
    await vi.waitFor(() => expect(city1Browser.identity().sameGiver.asked.getSnapshot().step).toBe("asked"), { timeout: 10_000 });
    expect(city1Browser.identity().sameGiver.asked.getSnapshot()).toMatchObject({
      step: "asked",
      city: { did: city2, origin: origin2, name: "第二城" },
      selectedDid: noaDid,
      signedOut: false,
    });

    await city1Browser.identity().sameGiver.give();
    await vi.waitFor(
      () =>
        expect(city2Browser.identity().sameReceiver.state.getSnapshot()).toMatchObject({
          step: "done",
          did: noaDid,
        }),
      { timeout: 10_000 },
    );

    await vi.waitFor(
      async () => {
        const rowsOnCity2 = await city2Browser.ctx.pod.query(noteSpec);
        const titles = new Map(rowsOnCity2.map((r) => [r.key, r.body.title]));
        expect(titles.get("k1")).toBe("Private note before rotation");
        expect(titles.get("k2")).toBe("Private note after rotation");
      },
      { timeout: 10_000 },
    );
    expect(city2Browser.ctx.keys.kv()).toBe(2);
    stopGiver?.();
    stopReceiver();
  } finally {
    vi.unstubAllGlobals();
    await new Promise<void>((resolve) => rogueServer.close(() => resolve()));
  }
}, 45_000);

test("joinDirect re-delivers the identical signed join packet after a dropped response and short-circuits once already waiting", async () => {
  const manualDir = mkdtempSync(join(tmpdir(), "pol-identity-manual-"));
  const manualPort = await freePort();
  const manualOrigin = `http://127.0.0.1:${manualPort}`;
  const manualPatch = join(manualDir, "layer.json");
  writeFileSync(
    manualPatch,
    JSON.stringify({
      source: "test-manual",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "disabled", id: "devdir", disabled: true },
        { op: "config", id: "http", config: { port: manualPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "auth", config: { loginPage: `${manualOrigin}/login` } },
        { op: "config", id: "did", config: { data: manualDir, directory, dev: true } },
        { op: "config", id: "records", config: { data: manualDir } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(manualDir, "city.json"), create: true, endpoint: manualOrigin, name: "审核城", admit: "manual" },
        },
      ],
    }),
  );
  const root = join(import.meta.dirname, "..", "..", "..", "..");
  const manualHost = spawn(process.execPath, [join(root, "apps/cli/src/main.ts"), "--profile", "dev", "--patch", manualPatch], {
    cwd: root,
    stdio: "ignore",
  });
  let manualCity = "";
  let browser: Awaited<ReturnType<typeof device>> | undefined;
  try {
    await vi.waitFor(
      async () => {
        const said = await cityAt(manualOrigin);
        if (!said?.did) throw new Error("manual host not up");
        manualCity = said.did;
      },
      { timeout: 30_000, interval: 200 },
    );

    browser = await device(manualOrigin, directory, manualCity, true);
    const id = browser.identity();
    await id.create.make("firstacct");
    const firstDid = (await id.load())?.did;
    expect(firstDid).toMatch(/^did:zu:/);

    await id.create.make("vis01", undefined, true);
    const secondDid = (await id.load())?.did;
    expect(secondDid).not.toBe(firstDid);

    const postedBodies: Uint8Array[] = [];
    let dropsLeft = 1;
    let hardOutage = false;
    const stopIntercept = browser.ctx.on("link/fetch", async (req) => {
      const u = new URL(req.url);
      if (req.method === "POST" && u.pathname === "/.well-known/zu-recs") {
        const cloneBytes = new Uint8Array(await req.clone().arrayBuffer());
        postedBodies.push(cloneBytes);
        if (hardOutage) return new Response("forbidden", { status: 403 });
        const res = await fetch(req);
        if (dropsLeft > 0) {
          dropsLeft -= 1;
          throw new TypeError("dropped response after host kept join record");
        }
        return res;
      }
      return fetch(req);
    });

    try {
      expect(await id.joinDirect("我是 vis01", "manual")).toBe("waiting");
      expect(postedBodies.length).toBe(2);
      expect(Buffer.from(postedBodies[1] as Uint8Array).equals(Buffer.from(postedBodies[0] as Uint8Array))).toBe(true);

      await browser.ctx.get("sync")?.now({ to: manualCity, type: "city/*" });
      expect(await id.joinDirect("我是 vis01", "manual")).toBe("waiting");
      expect(postedBodies.length).toBe(2);

      await id.create.make("vis02", undefined, true);
      postedBodies.length = 0;
      hardOutage = true;
      await expect(id.joinDirect("我是 vis02", "manual")).rejects.toThrow();
      expect(postedBodies.length).toBe(1);
      hardOutage = false;
      expect(await id.joinDirect("我是 vis02", "manual")).toBe("waiting");
      expect(postedBodies.length).toBe(2);
      expect(Buffer.from(postedBodies[1] as Uint8Array).equals(Buffer.from(postedBodies[0] as Uint8Array))).toBe(true);
    } finally {
      stopIntercept();
    }
  } finally {
    if (browser) {
      const idx = apps.indexOf(browser.app);
      if (idx >= 0) apps.splice(idx, 1);
      await browser.app.dispose();
    }
    manualHost.kill();
    rmSync(manualDir, { recursive: true, force: true });
  }
}, 45_000);
