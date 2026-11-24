// @vitest-environment happy-dom
//
// ui-identity as the device's page runs it, end to end: a city's host and the
// did:zu directory started from the dev profile (the pol command, in a process
// of its own: the host's code is the server's), and devices booted from the
// page profile through the loader with the page's module table. The row's
// models are driven as its pages drive them (the pages themselves are drawn in
// client.test.tsx). A new identity is made, registered, named in
// the city, its recovery key saved, and the device is at its desktop. Another
// device logs in with that recovery key: the first device's key stops
// counting. A third device logs in by the code a device that holds the
// identity reads: both say the same number, and it takes the key, and the
// standard kit's useMe and useApps follow at once (the desktop needs no
// refresh). Signing out loads the page afresh, so nothing of the person stays
// on a shared device. With no network, nothing is made, not half an identity.
// Unloading the row takes its pages away. Made-up keys only.

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { DidResolver, publicKeyOf, toMultikey } from "@pol/zu";
import type { Context } from "cordis";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { standardSources } from "../../../ui/src/standard.ts";
import type { UiIdentityService } from "../src/index.ts";

const apps: App[] = [];
let host: ChildProcess | undefined;
let dir = "";
let directory = "";
let origin = "";
let city = "";
let n = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** What the host's pol-city says, asked as a server would (no page, no CORS); undefined while it does not answer. */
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
  const [dirPort, at] = [await freePort(), await freePort()];
  directory = `http://127.0.0.1:${dirPort}`;
  origin = `http://127.0.0.1:${at}`;
  const patch = join(dir, "layer.json");
  writeFileSync(
    patch,
    JSON.stringify({
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: at, hostname: "127.0.0.1", origins: [] } },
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
}, 40_000);

afterAll(async () => {
  // What the devices wrote is still on its way to the host for a moment: stopping the host under it resets those
  // connections (ECONNRESET in the log), so the writes are let reach it first.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  for (const app of apps.reverse()) await app.dispose();
  host?.kill();
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

/** The page's module table, as apps/web main.ts has it. */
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

/** A device's page showing the city, reaching `at` for its host and `dirAt` for the directory. */
async function device(at = origin, dirAt = directory): Promise<{ app: App; ctx: Context; identity: () => UiIdentityService }> {
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "config", id: "host", config: { origin: at, city } },
      { op: "config", id: "link", config: { origin: at } },
      { op: "config", id: "store", config: { directory: dirAt, dev: true, keep: "memory", name: `identity-${n++}` } },
      { op: "config", id: "city", config: { city, label: "测试城" } },
      { op: "config", id: "garden", config: { origin: at, city, label: "测试城" } },
      { op: "config", id: "places", config: { home: city, current: city, directory: dirAt, dev: true } },
      { op: "config", id: "app-workshop", config: { catalog: `${at}/market/index.json`, followAfterMs: 0 } },
      { op: "config", id: "ui-city", config: { city, own: city, host: at, label: "测试城" } },
      { op: "config", id: "ui-identity", config: { directory: dirAt, dev: false, host: at } },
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
  // The directory has it, the kernel signs as it, the city says the name is theirs.
  expect(await new DidResolver({ directory, refreshMs: 0, ttlMs: 0 }).isCurrentKey(did, person?.publicKey as string)).toBe(true);
  expect(ctx.get("keys")?.did()).toBe(did);
  expect(await ctx.get("garden")?.find("lin")).toBe(did);
  // The recovery key, saved and filled back whole: the device keeps its copy (owner 2026-11-21) and goes to its desktop.
  const key = me.person.recoveryKey() as string;
  expect(await me.person.confirm(key.slice(-6))).toBe("no-match");
  expect(await me.person.confirm(key)).toBe("saved");
  expect(me.person.recoveryKey()).toBe(key);
  expect(me.person.person.getSnapshot()).toMatchObject({ recovery: "kept", due: false });
  ctx.layout.go("/");
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe("shell.home");
  // A second handle is not this city's to give twice.
  const other = await device();
  expect(await other.identity().create.check("lin")).toBe("taken");
}, 30_000);

test("logging in with the recovery key on another device stops the first device's key; the identity is one", async () => {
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
  expect(await resolver.isCurrentKey(did, firstKey)).toBe(false);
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
  // What the desktop reads, subscribed to before the key is taken.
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
  // The same signing key on both: linking stops no device.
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
    // Sign-out works even before confirming the recovery key: the account stays safely in the keyring.
    expect(await me.person.signOut()).toBeUndefined();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(await me.load()).toBeUndefined();
    expect(me.person.person.getSnapshot()).toBeUndefined();
    expect(me.person.accounts.getSnapshot().map((a) => [a.did, a.current])).toEqual([[deeDid, false]]);
    expect(ctx.layout.panelInfo.getSnapshot().path).toBe("/");

    // Create a second account alongside dee; both live in the keyring and can switch back and forth.
    await me.create.make("kai", undefined, true);
    const kaiDid = me.person.person.getSnapshot()?.did as string;
    expect(kaiDid).not.toBe(deeDid);
    expect(me.person.accounts.getSnapshot().map((a) => a.did)).toEqual([kaiDid, deeDid]);

    expect(await me.person.switchAccount(deeDid)).toBe(true);
    expect(me.person.person.getSnapshot()?.did).toBe(deeDid);

    // Save dee's recovery key, then remove dee from the device without re-entering the recovery key.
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
