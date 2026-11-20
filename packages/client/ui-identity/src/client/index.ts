// The row ui-identity, as ui-layout's row is written: it starts the service
// uiIdentity (../index.ts: the keys this origin holds and the models of the
// identity pages), then registers what is drawn, each a component given props
// and nothing else:
//
// - the pages in `main`, at their addresses: 新建身份 (/new), 恢复密钥
//   (/new/key), 登录 (/receive, /receive/scan, /recover), 连接新设备 (/give,
//   /link) and the login page another origin opens (/login);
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
import { type KeyFace, KeyPage } from "./key.tsx";
import { type LoginFace, LoginPage } from "./login.tsx";
import { MeButton, type MeButtonFace, type MeFace, MeSheet } from "./me.tsx";
import type { Chrome, Net, NetHooks, Say, Words } from "./page.tsx";
import { type ReceiveFace, ReceivePage, type ScanFace, ScanPage } from "./receive.tsx";
import { type RecoverFace, RecoverPage } from "./recover.tsx";
import { registerWhenMissing } from "./registerer.ts";
import { HOME, SaveCard, type SaveCardFace } from "./save-card.tsx";
import { IdentitySection, type SectionFace, type SectionProps } from "./section.tsx";

export const name = "ui-identity";
export const Config = Identity.Config;

/** The pages, by their key in `main` (the shell's own pages are shell.<名>). */
const PAGES = {
  new: "shell.new",
  key: "shell.new-key",
  receive: "shell.receive",
  scan: "shell.receive-scan",
  recover: "shell.recover",
  give: "shell.give",
  link: "shell.link",
  login: "shell.login",
} as const;

/**
 * dsh's registry as this plugin meets hall.section. 设置 declares the place when it registers (its `children`), and
 * the place's type is 设置's to merge into dsh's SlotMap, which only @pol/ui can do today; 设置 has not been
 * rewritten yet (P3). Until it is, the place is named here, with the one registration made in it (as 服务's is,
 * packages/app-services/src/client/index.ts).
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

/**
 * The places the desktop leaves for the identity (packages/client/ui-desk): the person's mark at the end of its top,
 * which opens 「我」's sheet, and the card under it that asks for the recovery key. Their types are the desktop's to
 * declare (its @pol/ui-desk/places); this package does not depend on the desktop's, so the places are named here with
 * the registrations made in them. A desktop that declares neither (the one drawn by hand) gets the card over it instead.
 */
interface DeskPlaces {
  inject(slot: "home.me" | "home.card", callback: () => () => void): () => void;
  register(
    options: { readonly name: "home.me" | "home.card"; readonly id: string; readonly locale: string; readonly inject: () => object },
    component: (props: never) => ReactNode,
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
  void import("@pol/ui/v02/ui").then(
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

/** Where the browser has a way to be asked (Chrome), it is asked to keep the key; elsewhere the form leaving the page tells it. */
function remember(account: string, key: string, person: string | null): void {
  const Credential = (globalThis as { PasswordCredential?: new (data: { id: string; password: string; name?: string }) => Credential })
    .PasswordCredential;
  if (!Credential) return;
  const data = person ? { id: account, password: key, name: person } : { id: account, password: key };
  void navigator.credentials?.store(new Credential(data)).catch(() => undefined);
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

  const ready = { new: cell(false), key: cell(false), give: cell(false) };
  const asked = cell<Asked>({ step: "opening" });
  /** Where 恢复密钥 leads once done: back to the upgrade's page when it was opened from there, else the desktop. */
  let after = "/";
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
    if (at.activePanelId === HOME) identity.toUpgrade();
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
        void create.opening().then((lead) => {
          if (!still()) return;
          if (lead) layout.go(lead);
          else ready.new.set(true);
        });
        break;
      case PAGES.key:
        ready.key.set(false);
        // Opened by the upgrade's page for a did:zu made there: back to it afterwards, where the rest of the upgrade is.
        after = at.from === `/${UPGRADE}` ? `/${UPGRADE}` : "/";
        void person.readKeys().then(() => {
          if (!still()) return;
          if (person.person.getSnapshot()?.recovery !== "unsaved") layout.go(after);
          else ready.key.set(true);
        });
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
        if (layout.panelInfo.getSnapshot().activePanelId === HOME) identity.toUpgrade();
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
  const keyFace: KeyFace = {
    ...chrome,
    hooks: { person: person.person, ready: ready.key },
    recoveryKey: person.recoveryKey,
    confirm: person.confirm,
    done: () => layout.go(after),
    copy,
    paste,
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
  const recoverFace: RecoverFace = { ...chrome, ...net, hooks: netHooks, check: recover.check, recover: recover.recover };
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
  at(PAGES.give, "/give", () => t("连接新设备"));
  at(PAGES.scan, "/receive/scan", () => words.kernel("登录"));
  at(PAGES.recover, "/recover", () => words.kernel("登录"));
  at(PAGES.key, "/new/key", () => words.kernel("恢复密钥"));
  at(PAGES.link, "/link", () => t("连接新设备"));
  at(PAGES.login, "/login", () => words.kernel("登录"));
  const locale = "pol-identity";
  ctx.slots.register({ name: "main", key: PAGES.new, locale, inject: () => createFace }, CreatePage);
  ctx.slots.register({ name: "main", key: PAGES.receive, locale, inject: () => receiveFace }, ReceivePage);
  ctx.slots.register({ name: "main", key: PAGES.give, locale, inject: () => giveFace }, GivePage);
  ctx.slots.register({ name: "main", key: PAGES.scan, locale, inject: () => scanFace }, ScanPage);
  ctx.slots.register({ name: "main", key: PAGES.recover, locale, inject: () => recoverFace }, RecoverPage);
  ctx.slots.register({ name: "main", key: PAGES.key, locale, inject: () => keyFace }, KeyPage);
  ctx.slots.register({ name: "main", key: PAGES.link, locale, inject: () => giveFace }, LinkPage);
  ctx.slots.register({ name: "main", key: PAGES.login, locale, inject: () => loginFace }, LoginPage);

  // ---- over the page

  const meFace: MeFace = { hooks: { person: person.person, open: identity.meOpen }, close: () => identity.closeMe(), words };
  // Another page: 「我」's sheet was about the desktop.
  ctx.effect(() => layout.panelInfo.subscribe(() => identity.closeMe()), "ui-identity.me");
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.me", locale, inject: () => meFace }, MeSheet),
  );
  // The card: in the desktop's place for it once the desktop leaves one, else over the desktop.
  const desk = ctx.slots as unknown as DeskPlaces;
  const inDesk = cell(false);
  const card = (where: "desk" | "overlay"): SaveCardFace => ({
    hooks: { person: person.person, inDesk },
    where,
    recoveryKey: person.recoveryKey,
    confirm: person.confirm,
    words,
  });
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.save", locale, inject: () => card("overlay") }, SaveCard),
  );
  desk.inject("home.card", () => {
    inDesk.set(true);
    const off = desk.register({ name: "home.card", id: "identity.save", locale, inject: () => card("desk") }, SaveCard);
    return () => {
      off();
      inDesk.set(false);
    };
  });
  const meButton: MeButtonFace = { hooks: { person: person.person }, openMe: () => identity.openMe(), words };
  desk.inject("home.me", () => desk.register({ name: "home.me", id: "identity.me", locale, inject: () => meButton }, MeButton));
  askWhenNeeded(ctx, words);
  ctx.inject(["registration"], (inner) => registerWhenMissing(inner, words));

  // ---- 设置's 身份

  const sectionFace: SectionFace = {
    hooks: { person: person.person },
    recoveryKey: person.recoveryKey,
    confirm: person.confirm,
    signOutRefusal: person.signOutRefusal,
    signOut: person.signOut,
    copy,
    remember,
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
