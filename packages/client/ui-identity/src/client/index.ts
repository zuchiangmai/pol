// The row ui-identity, as ui-layout's row is written: it starts the service
// uiIdentity (../index.ts: the keys this origin holds and the models of the
// identity pages), then registers what is drawn, each a component given props
// and nothing else:
//
// - the pages in `main`, at their addresses: 新建身份 (/new, then 恢复密钥
//   /new/key, 入城 /new/join and 欢迎 /new/done), 登录 (/receive,
//   /receive/ways, /receive/scan, /recover), 连接新设备 (/give, /link) and the
//   login page another origin opens (/login);
// - over the page (shell.overlay): 「我」's sheet, the card that asks for the
//   recovery key over the desktop, and the ask for an identity when someone
//   with none does something that is to be signed (asker.ts), and the ask for
//   the recovery key when the directory has lost the identity and the device
//   cannot register it again alone (registerer.ts);
// - 设置's 身份, in the place 设置 leaves (hall.section).
//
// What touches the browser is here, in the plugin, not in a component (dsh's
// interface adapter): the clipboard, the camera's viewfinder, the password
// manager, the page's name on a home screen, the opener of the login page and
// its messages, and asking the browser to keep this origin's storage. Each
// page's visit begins when the person moves to it and ends when they leave:
// what it holds open (a code's wait, the opener's messages) is stopped then.

import { cell, type Source } from "@pol/app-kit/source";
import type { RegistrationStatus } from "@pol/device";
import type { LayoutService } from "@pol/ui-layout";
import { keyMessage, READY, readLoginRequest } from "@pol/zu";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import { isHandle } from "../create.ts";
import { UiIdentityService as Identity, type UiIdentityService, UPGRADE, upgradePage } from "../index.ts";
import { storageKeeper } from "../keeper.ts";
import type { Asked, IdentityConfig } from "../model.ts";
import { askWhenNeeded } from "./asker.ts";
import { type CreateFace, CreatePage } from "./create.tsx";
import { type GiveFace, GivePage, LinkPage } from "./give.tsx";
import { DonePage, type JoinFace, JoinPage, type Standing } from "./join.tsx";
import type { SheetTools } from "./keeping.tsx";
import { type KeyFace, KeyPage } from "./key.tsx";
import { type LoginFace, LoginPage } from "./login.tsx";
import { type MeFace, MeSheet } from "./me.tsx";
import type { Chrome, Net, NetHooks, Say, Words } from "./page.tsx";
import { type ReceiveFace, ReceivePage, type ScanFace, ScanPage, WaysPage } from "./receive.tsx";
import { type RecoverFace, RecoverPage } from "./recover.tsx";
import { registerWhenMissing } from "./registerer.ts";
import { HOME, SaveCard, type SaveCardFace } from "./save-card.tsx";
import { IdentitySection, type SectionFace, type SectionProps } from "./section.tsx";
import { canShareSheet, shareSheet, sheetImage } from "./sheet.ts";
import { VerifyCard, type VerifyFace } from "./verify.tsx";

export const name = "ui-identity";
export const Config = Identity.Config;

/** The pages, by their key in `main` (the shell's own pages are shell.<名>). */
const PAGES = {
  new: "shell.new",
  key: "shell.new-key",
  join: "shell.new-join",
  done: "shell.new-done",
  receive: "shell.receive",
  ways: "shell.receive-ways",
  scan: "shell.receive-scan",
  recover: "shell.recover",
  give: "shell.give",
  link: "shell.link",
  login: "shell.login",
} as const;

/** These pages' addresses: a way in that began on one of them ends at the desktop, not back on it. */
const ADDRESSES = [
  "/new",
  "/new/key",
  "/new/join",
  "/new/done",
  "/receive",
  "/receive/ways",
  "/receive/scan",
  "/recover",
  "/give",
  "/link",
  "/login",
];
const ours = (from: string): boolean => ADDRESSES.includes(from.split(/[?#]/)[0] ?? "");

/**
 * dsh's registry as this plugin meets hall.section. 设置 declares the place when it registers (its `children`) and
 * merges its type into dsh's SlotMap (packages/app-hall/src/model.ts); this package does not depend on 设置's, so the
 * place is named here, with the one registration made in it (as 服务's is, packages/app-services/src/client/index.ts).
 */
interface HallSection {
  inject(slot: "hall.section", callback: () => () => void): () => void;
  register(
    options: {
      readonly name: "hall.section";
      readonly id: string;
      readonly order: number;
      readonly locale: string;
      readonly inject: () => SectionFace;
    },
    component: (props: SectionProps) => ReactNode,
  ): () => void;
}

/** Copies `text`; false when the browser would not. */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** What the clipboard holds; undefined when the browser does not say. */
async function paste(): Promise<string | undefined> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return undefined;
  }
}

/** V0.2's viewfinder (the shell's camera, kept in @pol/ui for now), opened in `box` once it has loaded; hidden when it cannot load. */
function lens(box: HTMLElement, onCode: (code: string) => void): () => void {
  let stop: (() => void) | undefined;
  let gone = false;
  void import("@pol/ui/qr").then(
    (ui) => {
      if (!gone) stop = ui.lens(box, onCode);
    },
    () => {
      box.hidden = true;
    },
  );
  return () => {
    gone = true;
    stop?.();
  };
}

/** The passport's service as 入城 meets it (packages/app-passport ctx.passport); this package does not depend on it. */
interface PassportService {
  standing(): Promise<Standing>;
  ask(): Promise<Standing>;
}

/** What the city is called on a home screen (index.html's apple-mobile-web-app-title). */
const appName = (): string | undefined =>
  globalThis.document?.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content") || undefined;

function register(ctx: Context): void {
  const identity = ctx.uiIdentity as UiIdentityService;
  const layout = ctx.layout as LayoutService;
  const { person, create, receiver, giver, recover } = identity;
  const host = identity.config.host;
  // The identity's own words are each registration's `t` (its locale, pol-identity); V0.2's domains beside them.
  const bind = (domain: string): Say => ctx.locale.bind(domain) as Say;
  const t = bind("pol-identity");
  const words: Words = {
    kernel: bind("kernel"),
    identity: bind("identity"),
    hall: bind("hall"),
    kiln: bind("kiln"),
    health: bind("health"),
    "pol-shell": bind("pol-shell"),
  };
  const chrome: Chrome = { back: () => layout.back(), words };
  // A button that needs the city's answer: while the directory has lost the identity, it asks for the recovery key.
  const UNKNOWN: Source<RegistrationStatus> = { getSnapshot: () => ({ state: "unknown" }), subscribe: () => () => {} };
  const netHooks: NetHooks = { registration: ctx.get("registration")?.source ?? UNKNOWN };
  const net: Net = { need: () => ctx.get("registration")?.need() };

  // ---- each page's visit

  const ready = { new: cell(false), key: cell(false), give: cell(false), join: cell(false) };
  /** How the person stands in the city, read when 入城 or 欢迎 is opened. */
  const standing = cell<Standing>("none");
  const passport = (): PassportService | undefined => ctx.get("passport") as PassportService | undefined;
  const readStanding = async (): Promise<Standing> => {
    const now = await (passport()?.standing() ?? Promise.resolve<Standing>("none")).catch((): Standing => "none");
    standing.set(now);
    return now;
  };
  // 保存恢复密钥 opened by the upgrade for the did:zu it made: the key is new, the old version's no longer used.
  const upgradedKey = cell(false);
  // 保存恢复密钥 opened by 新建身份 for the identity it made: 入城 after it, then 欢迎.
  const joiningKey = cell(false);
  const asked = cell<Asked>({ step: "opening" });
  /**
   * Where 恢复密钥 leads once done: back to the upgrade's page when it was opened from there; else to the page 新建身份
   * was opened from (a write that asked for an identity there), unless that was one of these pages; else the desktop.
   */
  let after = "/";
  let madeFrom = "/";
  /** The login page's opener and the identity it may be given, while the page is open. */
  let giving: { readonly to: Window; readonly origin: string; readonly did: string; readonly secret: Uint8Array } | undefined;

  /** The login page: the opener asks, the person answers (login.md "On the Same Device"). */
  function login(): () => void {
    const opener = globalThis.window?.opener as Window | null | undefined;
    let gone = false;
    let onMessage: ((e: MessageEvent) => void) | undefined;
    asked.set({ step: "opening" });
    void identity.load().then((held) => {
      if (gone) return;
      if (!opener) return asked.set({ step: "alone" });
      if (!held) return asked.set({ step: "none" });
      const heard = (e: MessageEvent): void => {
        if (e.source !== opener || !(e.data instanceof Uint8Array) || !readLoginRequest(e.data)) return;
        // the receiving origin is the one the browser reports, never one taken from a message
        giving = { to: opener, origin: e.origin, did: held.did, secret: held.secret };
        asked.set({ step: "asked", origin: e.origin, did: held.did });
      };
      onMessage = heard;
      addEventListener("message", heard);
      asked.set({ step: "waiting" });
      opener.postMessage(READY, "*");
    });
    return () => {
      gone = true;
      giving = undefined;
      if (onMessage) removeEventListener("message", onMessage);
    };
  }

  // What the page that is open holds, stopped when the person leaves it.
  let open: (() => void) | undefined;
  /** The visit last begun: a move to a page. The page an address is can change within one move, as pages register. */
  let seen = "";
  const keeper = storageKeeper(globalThis.navigator?.storage);

  const arrive = (): void => {
    const at = layout.panelInfo.getSnapshot();
    // Someone with no identity at the desktop, whom V0.2 left one: the upgrade's page in the desktop's place.
    identity.toUpgrade();
    const visit = `${at.move} ${at.activePanelId}`;
    if (visit === seen) return;
    seen = visit;
    const move = at.move;
    const still = (): boolean => layout.panelInfo.getSnapshot().move === move;
    open?.();
    open = undefined;
    // The person may have changed on another page (signed in, saved the key, the upgrade made an identity), and 设置
    // shows the name as the city has it now. The browser is asked to keep the storage once an identity is here.
    void person.readKeys().then(() => keeper.held(person.person.getSnapshot() !== undefined));
    switch (at.activePanelId) {
      case PAGES.new:
        ready.new.set(false);
        madeFrom = at.from !== undefined && !ours(at.from) ? at.from : "/";
        void create.opening().then((lead) => {
          if (!still()) return;
          if (lead) layout.go(lead);
          else ready.new.set(true);
        });
        break;
      case PAGES.key:
        ready.key.set(false);
        // Opened by the upgrade's page for a did:zu made there: back to it afterwards, where the rest of the upgrade is.
        after = at.from === `/${UPGRADE}` ? `/${UPGRADE}` : at.from === "/new" ? madeFrom : "/";
        upgradedKey.set(at.from === `/${UPGRADE}`);
        joiningKey.set(at.from === "/new");
        void person.readKeys().then(() => {
          if (!still()) return;
          if (person.person.getSnapshot()?.recovery !== "unsaved") layout.go(after);
          else ready.key.set(true);
        });
        break;
      case PAGES.join:
        ready.join.set(false);
        // Someone who lives here already, or whose join waits, is not asked again; nor where no passport can ask.
        void readStanding().then((now) => {
          if (!still()) return;
          if (!passport() || now === "resident" || now === "waiting") layout.go("/new/done");
          else ready.join.set(true);
        });
        break;
      case PAGES.done:
        void readStanding();
        break;
      case PAGES.scan:
        open = receiver.start();
        break;
      case PAGES.give:
        ready.give.set(false);
        void identity.load().then((held) => {
          if (!still()) return;
          if (!held) return layout.go("/");
          open = giver.start();
          ready.give.set(true);
        });
        break;
      case PAGES.link: {
        // The host sends the code's room here, the code's key after the #.
        const room = new URLSearchParams(at.search).get("room") ?? "";
        open = giver.start(`${host}/.well-known/zu-relay/${room}${at.hash}`);
        break;
      }
      case PAGES.login:
        open = login();
        break;
    }
  };
  ctx.effect(() => layout.panelInfo.subscribe(arrive), "ui-identity.moves");
  ctx.effect(() => () => open?.(), "ui-identity.open");

  // Whether the upgrade's page is on this device: 登录 offers the old version's recovery key while it is, and the
  // desktop leads there once it is.
  const upgradable = cell(upgradePage(ctx));
  ctx.effect(
    () =>
      ctx.slots.subscribe("main", () => {
        upgradable.set(upgradePage(ctx));
        identity.toUpgrade();
      }),
    "ui-identity.upgrade",
  );
  // V0.2's identities are read again in the background; one found later leads there too.
  if (layout.panelInfo.getSnapshot().activePanelId === HOME) identity.olds(() => identity.toUpgrade());
  arrive();

  // ---- the pages

  const createFace: CreateFace = {
    ...chrome,
    ...net,
    hooks: { person: person.person, ready: ready.new, ...netHooks },
    isHandle,
    check: create.check,
    make: create.make,
  };
  // The 恢复单 (sheet.ts): drawn on this device in the person's words, kept in their photos or files, read back by
  // V0.2's QR reader (@pol/ui/qr, loaded when a picture is chosen).
  const site = new URL(host).host;
  const cityName = (): string =>
    ((ctx.get("uiCity") as { city?: Source<{ name?: string }> } | undefined)?.city?.getSnapshot().name || appName() || site).trim();
  const sheet: SheetTools = {
    site,
    make: (p, key) =>
      sheetImage({
        city: cityName(),
        site,
        name: p.handle ?? p.name,
        did: p.did,
        key,
        date: new Date(),
        words: {
          title: t("恢复单"),
          account: t("账号"),
          key: words.kernel("恢复密钥"),
          warning: t("换设备时用它找回身份。谁拿到它，谁就能用你的身份。不要发给任何人。"),
        },
      }),
    fileName: (p) => `${t("恢复单")}-${cityName()}-${p.handle ?? p.name ?? p.did.slice(-6)}.png`,
    canShare: canShareSheet,
    share: shareSheet,
    read: async (file) => (await import("@pol/ui/qr")).readImage(file),
  };
  const keyFace: KeyFace = {
    ...chrome,
    hooks: { person: person.person, ready: ready.key, upgraded: upgradedKey, joining: joiningKey },
    recoveryKey: person.recoveryKey,
    confirm: person.confirm,
    done: () => layout.go(joiningKey.getSnapshot() ? "/new/join" : after),
    copy,
    paste,
    sheet,
  };
  const joinFace: JoinFace = {
    ...chrome,
    hooks: { person: person.person, ready: ready.join, standing },
    ask: async () => {
      const ask = passport()?.ask;
      const now = ask ? await ask() : "none";
      standing.set(now);
      return now;
    },
    invite: "/passport",
    leave: () => layout.go(madeFrom),
  };
  const receiveFace: ReceiveFace = { ...chrome, ...net, hooks: { upgradable, ...netHooks } };
  const scanFace: ScanFace = {
    ...chrome,
    hooks: { receiving: receiver.receiving, said: receiver.said },
    again: receiver.again,
    yes: receiver.yes,
    no: receiver.no,
    copy,
    now: Date.now,
  };
  const recoverFace: RecoverFace = {
    ...chrome,
    ...net,
    hooks: netHooks,
    check: recover.check,
    find: recover.find,
    recover: recover.recover,
    readSheet: sheet.read,
  };
  const giveFace: GiveFace = {
    ...chrome,
    hooks: { giving: giver.giving, said: giver.said, ready: ready.give },
    take: giver.take,
    allow: giver.allow,
    cancel: giver.cancel,
    lens,
    appName,
  };
  const loginFace: LoginFace = {
    ...chrome,
    hooks: { asked },
    give: () => {
      const out = giving;
      if (!out) return;
      out.to.postMessage(keyMessage(out.did, out.secret), out.origin);
      globalThis.close();
    },
    refuse: () => globalThis.close(),
  };
  const at = (key: string, exact: string, title: () => string): void => void layout.page({ key, exact: [exact], title });
  at(PAGES.new, "/new", () => words.kernel("新建身份"));
  at(PAGES.receive, "/receive", () => words.kernel("登录"));
  at(PAGES.ways, "/receive/ways", () => t("我已有身份"));
  at(PAGES.give, "/give", () => t("连接新设备"));
  at(PAGES.scan, "/receive/scan", () => words.kernel("登录"));
  at(PAGES.recover, "/recover", () => words.kernel("登录"));
  at(PAGES.key, "/new/key", () => words.kernel("恢复密钥"));
  at(PAGES.join, "/new/join", () => words.kernel("新建身份"));
  at(PAGES.done, "/new/done", () => words.kernel("新建身份"));
  at(PAGES.link, "/link", () => t("连接新设备"));
  at(PAGES.login, "/login", () => words.kernel("登录"));
  const locale = "pol-identity";
  ctx.slots.register({ name: "main", key: PAGES.new, locale, inject: () => createFace }, CreatePage);
  ctx.slots.register({ name: "main", key: PAGES.receive, locale, inject: () => receiveFace }, ReceivePage);
  ctx.slots.register({ name: "main", key: PAGES.ways, locale, inject: () => receiveFace }, WaysPage);
  ctx.slots.register({ name: "main", key: PAGES.give, locale, inject: () => giveFace }, GivePage);
  ctx.slots.register({ name: "main", key: PAGES.scan, locale, inject: () => scanFace }, ScanPage);
  ctx.slots.register({ name: "main", key: PAGES.recover, locale, inject: () => recoverFace }, RecoverPage);
  ctx.slots.register({ name: "main", key: PAGES.key, locale, inject: () => keyFace }, KeyPage);
  ctx.slots.register({ name: "main", key: PAGES.join, locale, inject: () => joinFace }, JoinPage);
  ctx.slots.register({ name: "main", key: PAGES.done, locale, inject: () => joinFace }, DonePage);
  ctx.slots.register({ name: "main", key: PAGES.link, locale, inject: () => giveFace }, LinkPage);
  ctx.slots.register({ name: "main", key: PAGES.login, locale, inject: () => loginFace }, LoginPage);

  // ---- over the page

  const meFace: MeFace = { hooks: { person: person.person, open: identity.meOpen, ...netHooks }, close: () => identity.closeMe(), words };
  // Another page: 「我」's sheet was about the desktop.
  ctx.effect(() => layout.panelInfo.subscribe(() => identity.closeMe()), "ui-identity.me");
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.me", locale, inject: () => meFace }, MeSheet),
  );
  // The card over the desktop: the desktop leaves it to this row (ui-desk).
  const card: SaveCardFace = { hooks: { person: person.person }, save: () => layout.go("/new/key"), words };
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.save", locale, inject: () => card }, SaveCard),
  );
  // Now and then, on the device that keeps the key: 验证你的恢复密钥 (verify.tsx).
  const verifyFace: VerifyFace = {
    hooks: { person: person.person },
    recoveryKey: person.recoveryKey,
    confirm: person.confirm,
    later: person.later,
    copy,
    paste,
    sheet,
    site,
    words,
  };
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.verify", locale, inject: () => verifyFace }, VerifyCard),
  );
  askWhenNeeded(ctx, words);
  ctx.inject(["registration"], (inner) => registerWhenMissing(inner, words));

  // ---- 设置's 身份

  const sectionFace: SectionFace = {
    ...net,
    hooks: { person: person.person, ...netHooks },
    recoveryKey: person.recoveryKey,
    confirm: person.confirm,
    signOutRefusal: person.signOutRefusal,
    signOut: person.signOut,
    copy,
    paste,
    sheet,
    words,
    garden: () => layout.go(layout.addressOf("garden")),
  };
  const slots = ctx.slots as unknown as HallSection;
  // 身份 is first in the place (0), 服务 after it.
  slots.inject("hall.section", () =>
    slots.register({ name: "hall.section", id: "identity", order: 0, locale, inject: () => sectionFace }, IdentitySection),
  );
}

export async function apply(ctx: Context, config: IdentityConfig): Promise<void> {
  await ctx.plugin(Identity, config);
  ctx.inject(["slots", "layout", "locale", "uiIdentity"], register);
}
