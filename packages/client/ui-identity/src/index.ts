// ui-identity's object layer, the service `uiIdentity`: the person on this
// device and the pages that make, receive, hand over and recover an identity
// (zumind 0160 plan: ui-identity). The row is client/index.ts, which starts
// this service and lays the ask for an identity over the page (client/ask.tsx).
// Moved as they were out of apps/web main.ts and identity/ (P1b): the pages
// are drawn by hand (pages.ts) and put in `main` through the shell's
// transitional component (@pol/ui/dom-page) until P2 rewrites them.
//
// The row holds the keys this origin keeps (keys.ts) and loads them into the
// kernel's keys service as the page starts, before any page is drawn; it
// hands 设置's 身份 only what it shows and may ask for (settings-api.ts,
// zumind 0121); it goes on with the upgrade from V0.2 where it stopped
// (wire.ts); and it asks the browser to keep this origin's storage once an
// identity is here (keeper.ts). Its row is granted the person's name in the
// city (garden/name) and nothing else (packages/bundle-page).

import { field, fields } from "@pol/boot/config";
import { identityOf } from "@pol/device";
import type {} from "@pol/garden/device";
import type {} from "@pol/ui";
import { domPage, type Page } from "@pol/ui/dom-page";
import { domain } from "@pol/ui/words";
import type { UiCityService } from "@pol/ui-city";
import type {} from "@pol/ui-layout";
import { DidResolver } from "@pol/zu";
import { type Context, Service } from "cordis";
import { storageKeeper } from "./keeper.ts";
import { type Held, type Keys, keysHere } from "./keys.ts";
import { type IdentityConfig, type IdentityPages, identityPages } from "./pages.ts";
import { type Identity, identityApi } from "./settings-api.ts";
import { VERSION } from "./version.ts";
import { lendRecoveryKey, upgradeSteps } from "./wire.ts";

export type { Held } from "./keys.ts";

declare module "cordis" {
  interface Context {
    uiIdentity: UiIdentityService;
  }
}

const tId = domain("pol-identity");
const tKernel = domain("kernel");

/** The pages of `main` that show 设置, where 身份 is a section: opening one reads the keys again for it. */
const SETTINGS = new Set(["shell.settings", "shell.me", "shell.settings-section"]);

export class UiIdentityService extends Service {
  static readonly inject = ["slots", "layout", "uiCity", "views"];
  static readonly Config = fields<IdentityConfig>({
    directory: field.string("http://127.0.0.1:4101"),
    dev: field.boolean(false),
    host: field.string(""),
  });
  static readonly about = { title: "身份", summary: "本机的身份：新建、登录、交出、连接、找回", version: VERSION };

  /** 设置's 身份, the shell's side (settings-api.ts). */
  readonly person: Identity;
  private readonly pages: IdentityPages;
  private readonly keys: Keys;

  constructor(ctx: Context, config: IdentityConfig) {
    super(ctx, "uiIdentity");
    const layout = ctx.layout;
    const city = ctx.uiCity as UiCityService;
    const host = config.host || (typeof location === "undefined" ? "" : location.origin);
    const resolver = new DidResolver({ directory: config.directory, dev: config.dev, refreshMs: 0 });
    const keys = keysHere();
    this.keys = keys;
    const { load, save, forget } = keys;
    this.person = identityApi({
      load,
      save,
      forget,
      name: async () => (await ctx.get("garden")?.mine())?.name ?? null,
      left: () => layout.go("/"),
    });
    const person = this.person;
    this.pages = identityPages({ ctx, layout, city, config: { ...config, host }, person, resolver, keys });

    // 设置's 身份 (packages/ui/src/views/identity), which fills V0.2's hall.section.
    ctx.views.show("identity.section", person);
    void person.refresh();

    // The pages, each at its addresses, drawn again when the city's name is read.
    const pages = this.pages;
    const own = (key: string, exact: string, title: () => string, draw: (page: Page) => Promise<void>): void => {
      layout.page({ key, exact: [exact], title });
      domPage(ctx, { key, draw, again: ["ui-city/named"] });
    };
    own("shell.new", "/new", () => tKernel("新建身份"), pages.create);
    own("shell.receive", "/receive", () => tKernel("登录"), pages.receive);
    own("shell.give", "/give", () => tId("连接新设备"), pages.give);
    own("shell.receive-scan", "/receive/scan", () => tKernel("登录"), pages.receiveScan);
    own("shell.recover", "/recover", () => tKernel("登录"), pages.recoverPage);
    own("shell.new-key", "/new/key", () => tKernel("恢复密钥"), pages.keyPage);
    own("shell.link", "/link", () => tId("连接新设备"), pages.linkPage);
    own("shell.login", "/login", () => tKernel("登录"), pages.loginPage);

    // The upgrade from V0.2 (packages/upgrade model.ts) goes on from where it stopped, quietly: what waited for the
    // city, for an office or for others to upgrade is done now, and again by itself when the city can be reached.
    const upgrading = upgradeSteps(ctx, { city: city.did, directory: config.directory, resolver, save });
    void upgrading?.resume().catch((err: unknown) => ctx.logger("upgrade").debug(err));
    // The kernel asks for the recovery key when the directory has lost the identity (ctx.registration): while this
    // origin still keeps it, the device registers the identity again by itself.
    lendRecoveryKey(ctx, load);

    // At each move: 设置 reads the keys again for its 身份; the browser is asked to keep the storage once an
    // identity is here.
    const keeper = storageKeeper();
    let seen = -1;
    const moved = (): void => {
      const at = layout.panelInfo.getSnapshot();
      if (at.move === seen) return;
      seen = at.move;
      if (at.activePanelId !== null && SETTINGS.has(at.activePanelId)) void person.refresh();
      if (!keeper.asked()) void load().then((held) => keeper.held(held !== undefined));
    };
    ctx.effect(() => layout.panelInfo.subscribe(moved), "ui-identity.moves");
    moved();
  }

  /** The person on this device, for the kernel's keys service, whatever page opens first: the row is up once it is. */
  async [Service.init](): Promise<void> {
    const unlocked = await this.keys.load();
    if (unlocked) this.ctx.get("keys")?.load(identityOf(unlocked.did, unlocked.secret));
  }

  /** The keys this origin holds; undefined with no identity here. */
  load(): Promise<Held | undefined> {
    return this.keys.load();
  }

  /** With no identity here, takes someone V0.2 left an identity for to the upgrade's page; true when it did. */
  toUpgrade(): Promise<boolean> {
    return this.pages.toUpgrade();
  }

  /** Opens the sheet under the avatar. */
  meSheet(did: string): void {
    this.pages.meSheet(did);
  }

  /** The card at the bottom of the desktop until the recovery key is saved; `done` once it is. */
  saveRemind(held: Held, done: () => void): HTMLElement | undefined {
    return this.pages.saveRemind(held, done);
  }
}

export default UiIdentityService;
