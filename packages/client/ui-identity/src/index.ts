// ui-identity's object layer, the service `uiIdentity` (zumind 0160 plan:
// ui-identity): the keys this origin holds (keys.ts) and the models the
// identity pages are drawn from, each a source and actions: the person on this
// device and where their recovery key is (person.ts), 新建身份 (create.ts),
// receiving and handing over an identity between devices (link.ts), and
// 使用恢复密钥登录 (recover.ts). It goes on with the upgrade from V0.2 where
// it stopped (wire.ts). No React here: the row is client/index.ts, which
// starts this service and registers the pages, the sheets and 设置's 身份
// (client/), and puts what touches the browser beyond the keys (the camera,
// the clipboard, the opener of the login page) in its apply.
//
// What reaches the outside is here: the keys in IndexedDB, the directory,
// the relay between devices, the city's names. The row is granted the
// person's name in the city (garden/name) and nothing else
// (packages/bundle-page).

import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { field, fields } from "@pol/boot/config";
import { identityOf } from "@pol/contract/identity";
import type { RecordClient } from "@pol/device";
import type {} from "@pol/garden/device";
import { domain } from "@pol/locale/words";
import type { UiCityService } from "@pol/ui-city";
import type {} from "@pol/ui-layout";
import type {} from "@pol/upgrade/device";
import type { UpgradeModel } from "@pol/upgrade/model";
import {
  type AuditEntry,
  DidResolver,
  keyBelongs,
  newLoginCode,
  type PlcOperation,
  postSealed,
  readKeyMessage,
  resolveHandle,
  submitOperation,
  waitForSealed,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { type CreateModel, createModel, unlockWith } from "./create.ts";
import { claimHandle } from "./handle.ts";
import { type Held, type Keys, keysHere } from "./keys.ts";
import { type Giver, giver, type Receiver, receiver } from "./link.ts";
import type { IdentityConfig } from "./model.ts";
import { type PersonModel, personModel } from "./person.ts";
import { type RecoverModel, recoverModel } from "./recover.ts";
import { VERSION } from "./version.ts";
import { lendRecoveryKey, upgradeSteps } from "./wire.ts";

export type { Held } from "./keys.ts";
export type { IdentityConfig, Person } from "./model.ts";

declare module "cordis" {
  interface Context {
    uiIdentity: UiIdentityService;
  }
}

const tId = domain("pol-identity");

/** How long another city's host has to say its name before the question says only its site. */
const CITY_MS = 3000;

export class UiIdentityService extends Service {
  static readonly inject = ["uiCity", "layout", "slots"];
  static readonly Config = fields<IdentityConfig>({
    directory: field.string("http://127.0.0.1:4101"),
    dev: field.boolean(false),
    host: field.string(""),
  });
  static readonly about = { title: "身份", summary: "本机的身份：新建、登录、交出、连接、找回", version: VERSION };

  /** The person on this device and where their recovery key is. */
  readonly person: PersonModel;
  /** 新建身份. */
  readonly create: CreateModel;
  /** 登录 with a device that holds the identity: this device's code. */
  readonly receiver: Receiver;
  /** 连接新设备: the identity handed to a new device's code. */
  readonly giver: Giver;
  /** 使用恢复密钥登录. */
  readonly recover: RecoverModel;
  /** Whether 「我」's sheet is open (the desktop's avatar opens it). */
  readonly meOpen: Source<boolean>;
  /** The config, with the page's own origin as `host`. */
  readonly config: IdentityConfig;

  // What changes is kept in one object: a service reached through another plugin's ctx is an object derived from
  // this one, and a field set there would not be set here.
  private readonly m: {
    readonly keys: Keys;
    readonly me: Cell<boolean>;
    /** Whether V0.2 left an identity on this origin, as last read. */
    olds: boolean;
    /** The upgrade's table of steps, resumed once the keys are loaded in [Service.init]. */
    upgrading: UpgradeModel | undefined;
  };

  constructor(ctx: Context, config: IdentityConfig) {
    super(ctx, "uiIdentity");
    const city = ctx.uiCity as UiCityService;
    const host = config.host || (typeof location === "undefined" ? "" : location.origin);
    this.config = { ...config, host };
    const { directory, dev } = config;
    const resolver = new DidResolver({ directory, dev, refreshMs: 0 });
    const keys = keysHere();
    const me = cell(false);
    this.m = { keys, me, olds: false, upgrading: undefined };
    this.meOpen = { getSnapshot: me.getSnapshot, subscribe: me.subscribe };
    const { load, save, forget } = keys;
    const unlock = (did: string, secret: Uint8Array): void => unlockWith(ctx.get("keys"))(did, secret);

    this.person = personModel({
      load,
      save,
      forget,
      name: async () => (await ctx.get("garden")?.mine())?.name ?? null,
      handle: async () => (await ctx.get("garden")?.mine())?.handle ?? null,
      left: () => this.leave(),
    });
    const person = this.person;

    this.create = createModel({
      load,
      save,
      person,
      garden: () => ctx.get("garden"),
      write: () => {
        const store = ctx.get("store") as RecordClient | undefined;
        return store ? (record) => store.write(record) : undefined;
      },
      unlock,
      city: city.did,
      config: this.config,
    });

    this.receiver = receiver({
      newCode: () => newLoginCode(host),
      wait: (roomUrl, signal) => waitForSealed(roomUrl, { signal }),
      // The checks of login.md "Receiving the Key": the key's public half is one of the DID's signing keys now.
      accept: async (bytes) => {
        const msg = readKeyMessage(bytes);
        if (!msg || !(await keyBelongs(msg, (did, pub) => resolver.isCurrentKey(did, pub)))) return false;
        await save({ did: msg.did, secret: msg.key });
        unlock(msg.did, msg.key);
        await person.readKeys();
        return true;
      },
      current: async () => (await load())?.did,
    });

    this.giver = giver({
      held: load,
      post: (roomUrl, sealed) => postSealed(roomUrl, sealed),
      name: async () => (await ctx.get("garden")?.mine())?.name ?? undefined,
      // This city's name as the shell shows it (useCity's), once it has one; another city's as its host says it.
      cityOf: (origin) => (origin === host ? Promise.resolve(city.city.getSnapshot().name || undefined) : cityAt(origin)),
    });

    // A name with no dot is a name in this city (garden/name), as 保存恢复密钥 files the key under it; else a handle.
    const handleOrigin = (handle: string): string =>
      dev && handle.endsWith(".localhost") ? `http://${handle}:${location.port}` : `https://${handle}`;
    const handleFetch: typeof fetch = (input, init) =>
      fetch(
        String(input).replace(/^https?:\/\/([^/]+\.localhost)\//, (_m, name: string) => `${handleOrigin(name)}/`),
        init,
      );
    const log = async (did: string): Promise<AuditEntry[]> => {
      const res = await fetch(`${directory.replace(/\/$/, "")}/${did}/log/audit`);
      if (!res.ok) throw new Error(res.status === 404 ? tId("目录里没有这个身份") : tId("目录回答 {status}", { status: res.status }));
      return (await res.json()) as AuditEntry[];
    };
    const submit = (did: string, op: PlcOperation): Promise<void> => submitOperation(directory, did, op);
    // The handle this city issued for the person's name, claimed in their DID document by the device that keeps the
    // recovery key (handle.ts): when it is first read, and again when it changes (a new name).
    let claimedFor: string | null = null;
    const claim = (): void => {
      const p = person.person.getSnapshot();
      if (!p?.handle || (p.recovery !== "kept" && p.recovery !== "unsaved") || claimedFor === `${p.did} ${p.handle}`) return;
      claimedFor = `${p.did} ${p.handle}`;
      const handle = p.handle;
      void claimHandle({ load, handle: async () => handle, log, submit }).catch(() => {
        claimedFor = null;
      });
    };
    person.person.subscribe(claim);
    this.recover = recoverModel({
      log,
      submit,
      resolveName: async (handle) =>
        handle.includes(".") ? resolveHandle(handle, { fetch: handleFetch, dev }) : ((await ctx.get("garden")?.find(handle)) ?? undefined),
      keep: async (held) => {
        await save(held);
        unlock(held.did, held.secret);
        await person.readKeys();
      },
    });

    // The upgrade from V0.2 (packages/upgrade model.ts) is wired here so its guide is registered at once, and resumed
    // in [Service.init] after this origin's identity is loaded into ctx.keys (otherwise resume() sees no identity yet
    // and discards the saved steps).
    this.m.upgrading = upgradeSteps(ctx, { city: city.did, directory, resolver, save });
    // The kernel asks for the recovery key when the directory has lost the identity (ctx.registration): while this
    // origin still keeps it, the device registers the identity again by itself.
    lendRecoveryKey(ctx, load);
  }

  /**
   * The person on this device, for the kernel's keys service, whatever page opens first: the row is up once it is.
   * Whether V0.2 left an identity here is read too, so the desktop knows at once where someone with none goes.
   */
  async [Service.init](): Promise<void> {
    const unlocked = await this.m.keys.load();
    if (unlocked) this.ctx.get("keys")?.load(identityOf(unlocked.did, unlocked.secret));
    // Resume only after ctx.keys holds this origin's identity so resume() keeps the saved table and picks up where it stopped.
    void this.m.upgrading?.resume().catch((err: unknown) => this.ctx.logger("upgrade").debug(err));
    // Not the name: the city may not answer now, and no page waits for it.
    await Promise.all([this.person.readKeys(), this.readOlds()]);
  }

  /** The keys this origin holds; undefined with no identity here. */
  load(): Promise<Held | undefined> {
    return this.m.keys.load();
  }

  /**
   * After signing out: the page leaves for the desktop as nobody's and is loaded afresh, so nothing of the person who
   * left stays in it (the kernel's signer, what was read with their key, their apps and offices), as a device the next
   * person uses needs. Without a page that can reload (a test), it only leaves for the desktop.
   */
  leave(): void {
    this.ctx.layout.go("/", { replace: true });
    globalThis.location?.reload();
  }

  /**
   * Takes someone with no identity on this device to 登录 (/receive), whose foot has 新建身份 too: the desktop's
   * button at the end of its top while no one is here (owner 2026-11-21, 「右上角的登录按钮」).
   */
  login(): void {
    this.ctx.layout.go("/receive");
  }

  /** Opens 「我」's sheet (the desktop's avatar). */
  openMe(): void {
    this.m.me.set(true);
  }

  /** Closes 「我」's sheet. */
  closeMe(): void {
    this.m.me.set(false);
  }

  /**
   * Whether V0.2 left an identity on this origin, as last read; read again in the background, `then` told when the
   * answer changed.
   */
  olds(then?: () => void): boolean {
    const was = this.m.olds;
    void this.readOlds().then(() => {
      if (this.m.olds !== was) then?.();
    });
    return was;
  }

  /**
   * With no identity here, takes someone V0.2 left an identity for to the upgrade's page, in place of the desktop:
   * the address becomes its address, with no entry of its own, so going back leaves it, and someone who came back
   * from it gets the desktop. Only while the upgrade's page is on this device: its row shows it in `main`. True when
   * the person was taken there.
   */
  toUpgrade(): boolean {
    const layout = this.ctx.layout;
    if (this.person.person.getSnapshot() !== undefined || !this.m.olds || !upgradePage(this.ctx)) return false;
    // Only from the desktop, and not back to where the person just came from: asked twice, it goes once.
    const at = layout.panelInfo.getSnapshot();
    if (at.activePanelId !== DESK || at.from === "/upgrade") return false;
    layout.go("/upgrade", { replace: true });
    return true;
  }

  private async readOlds(): Promise<void> {
    const upgrade = this.ctx.get("upgrade");
    this.m.olds = upgrade ? (await upgrade.listOld().catch(() => [])).length > 0 : false;
  }
}

/** The upgrade's page is drawn by the entry its row shows in `main` under the row's name (packages/upgrade GUIDE). */
export const UPGRADE = "upgrade";

/** The desktop's key in `main` (packages/client/ui-desk). */
const DESK = "shell.home";

/** Whether the upgrade's page is on this device: its row shows it in `main`. */
export const upgradePage = (ctx: Context): boolean => ctx.slots.entriesOfSlot("main").some((entry) => entry.options.key === UPGRADE);

/** Another city's name, as its host's pol-city says it; undefined when it does not say in time. */
async function cityAt(origin: string): Promise<string | undefined> {
  const res = await fetch(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(CITY_MS) }).catch(() => undefined);
  const body = res?.ok ? ((await res.json().catch(() => undefined)) as { name?: unknown } | undefined) : undefined;
  return typeof body?.name === "string" && body.name !== "" ? body.name : undefined;
}

export default UiIdentityService;
