// The row ui-identity, as ui-layout's row is written: it starts the service
// uiIdentity (../index.ts: the multi-account keyring this origin holds and the
// models of the identity pages), then registers what is drawn, each a component
// given props and nothing else.

import { cell, type Source } from "@pol/app-kit/source";
import type { RegistrationStatus } from "@pol/device";
import { withSaid } from "@pol/ui/helpers";
import type { LayoutService } from "@pol/ui-layout";
import { keyMessage, READY, readLoginRequest } from "@pol/zu";
import type { Context } from "cordis";
import { isHandle } from "../create.ts";
import { UiIdentityService as Identity, type UiIdentityService, UPGRADE, upgradePage } from "../index.ts";
import { storageKeeper } from "../keeper.ts";
import type { Asked, IdentityConfig } from "../model.ts";
import { consumeReturnTo, isEmbeddedBrowser, readReturnTo, saveReturnTo } from "../start.ts";
import { askWhenNeeded } from "./asker.ts";
import { type CreateFace, CreatePage } from "./create.tsx";
import { type GiveFace, GivePage, LinkPage } from "./give.tsx";
import { DonePage, type HeldCityInvite, type JoinFace, JoinPage, type Standing } from "./join.tsx";
import type { SheetTools } from "./keeping.tsx";
import { type KeyFace, KeyPage } from "./key.tsx";
import { type LoginFace, LoginPage } from "./login.tsx";
import { type MeFace, MeSheet } from "./me.tsx";
import type { Chrome, Net, NetHooks, Say, Words } from "./page.tsx";
import { AddAccountPage, type ReceiveFace, ReceivePage, type ScanFace, ScanPage, WaysPage } from "./receive.tsx";
import { type RecoverFace, RecoverPage } from "./recover.tsx";
import { registerWhenMissing } from "./registerer.ts";
import { HOME, SaveCard, type SaveCardFace } from "./save-card.tsx";
import { IdentitySection, type SectionFace } from "./section.tsx";
import { canShareSheet, shareSheet, sheetImage } from "./sheet.ts";
import { VerifyCard, type VerifyFace } from "./verify.tsx";

export const name = "ui-identity";
export const Config = Identity.Config;

const PAGES = {
  new: "shell.new",
  key: "shell.new-key",
  join: "shell.new-join",
  done: "shell.new-done",
  receive: "shell.receive",
  add: "shell.receive-add",
  ways: "shell.receive-ways",
  scan: "shell.receive-scan",
  recover: "shell.recover",
  give: "shell.give",
  link: "shell.link",
  login: "shell.login",
} as const;

const ADDRESSES = [
  "/new",
  "/new/key",
  "/new/join",
  "/new/done",
  "/receive",
  "/receive/add",
  "/receive/ways",
  "/receive/scan",
  "/recover",
  "/give",
  "/link",
  "/login",
];
const ours = (from: string): boolean => ADDRESSES.includes(from.split(/[?#]/)[0] ?? "");

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function paste(): Promise<string | undefined> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return undefined;
  }
}

function lens(box: HTMLElement, onCode: (code: string) => void): () => void {
  let stop: (() => void) | undefined;
  let gone = false;
  void import("@pol/qr").then(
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

interface PassportService {
  standing(): Promise<Standing>;
  ask(note?: string): Promise<Standing>;
  heldInvite?(city?: string): HeldCityInvite | undefined;
  claimHeld?(city?: string): Promise<Standing>;
  admission?(city?: string): Promise<"open" | "manual">;
}

const appName = (): string | undefined =>
  globalThis.document?.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content") || undefined;

function register(ctx: Context): void {
  const identity = ctx.uiIdentity as UiIdentityService;
  const layout = ctx.layout as LayoutService;
  const { person, create, receiver, giver, recover } = identity;
  const host = identity.config.host;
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
  const chrome: Chrome = {
    back: () => {
      const from = layout.panelInfo.getSnapshot().from;
      if ((from === undefined || !ours(from)) && person.person.getSnapshot()?.did !== identity.bootedDid()) {
        identity.enter(from ?? "/");
        return;
      }
      layout.back();
    },
    words,
    embedded: isEmbeddedBrowser(),
  };
  const UNKNOWN: Source<RegistrationStatus> = { getSnapshot: () => ({ state: "unknown" }), subscribe: () => () => {} };
  const netHooks: NetHooks = { registration: ctx.get("registration")?.source ?? UNKNOWN };
  const net: Net = { need: () => ctx.get("registration")?.need() };

  const ready = { new: cell(false), key: cell(false), give: cell(false), join: cell(false) };
  const standing = cell<Standing>("none");
  const heldInvite = cell<HeldCityInvite | null>(null);
  const admitMode = cell<"open" | "manual">("manual");
  const passport = (): PassportService | undefined => ctx.get("passport") as PassportService | undefined;
  const unmountedNewAccount = (): boolean => {
    const booted = identity.bootedDid();
    const active = person.person.getSnapshot()?.did;
    return booted !== undefined && active !== undefined && booted !== active;
  };
  const readStanding = async (): Promise<Standing> => {
    const p = passport();
    const [now, mode] = await Promise.all([
      unmountedNewAccount()
        ? identity.standingDirect().catch((): Standing => "visitor")
        : (p?.standing() ?? Promise.resolve<Standing>("none")).catch((): Standing => "none"),
      (p?.admission?.() ?? Promise.resolve<"open" | "manual">("manual")).catch((): "open" | "manual" => "manual"),
    ]);
    heldInvite.set(unmountedNewAccount() ? null : (p?.heldInvite?.() ?? null));
    admitMode.set(mode);
    standing.set(now);
    return now;
  };
  const upgradedKey = cell(false);
  const joiningKey = cell(false);
  const asked = cell<Asked>({ step: "opening" });
  let after = "/";
  let madeFrom = "/";
  let giving: { readonly to: Window; readonly origin: string; readonly did: string; readonly secret: Uint8Array } | undefined;

  function login(): () => void {
    const opener = globalThis.window?.opener as Window | null | undefined;
    let gone = false;
    let onMessage: ((e: MessageEvent) => void) | undefined;
    asked.set({ step: "opening" });
    void Promise.all([identity.load(), identity.listHeld()]).then(([active, all]) => {
      if (gone) return;
      if (!opener) return asked.set({ step: "alone" });
      const held = active ?? all[0];
      if (!held) return asked.set({ step: "none" });
      const heard = (e: MessageEvent): void => {
        if (e.source !== opener || !(e.data instanceof Uint8Array) || !readLoginRequest(e.data)) return;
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

  let open: (() => void) | undefined;
  let seen = "";
  const keeper = storageKeeper(globalThis.navigator?.storage);

  const arrive = (): void => {
    const at = layout.panelInfo.getSnapshot();
    identity.toUpgrade();
    const visit = `${at.move} ${at.activePanelId} ${at.search}`;
    if (visit === seen) return;
    seen = visit;
    const still = (): boolean => {
      const now = layout.panelInfo.getSnapshot();
      return `${now.move} ${now.activePanelId} ${now.search}` === visit;
    };
    open?.();
    open = undefined;
    const keysRead = person.readKeys();
    void keysRead.then(() => keeper.held(person.person.getSnapshot() !== undefined || person.accounts.getSnapshot().length > 0));
    switch (at.activePanelId) {
      case PAGES.new: {
        const adding = new URLSearchParams(at.search).get("add") === "1";
        if (!adding && at.from !== undefined && !ours(at.from)) {
          madeFrom = at.from;
          saveReturnTo(at.from);
        } else if (!adding) {
          madeFrom = readReturnTo() ?? "/";
        } else {
          madeFrom = "/";
        }
        const snap = person.person.getSnapshot();
        if (adding || (snap !== undefined && snap.recovery !== "unsaved")) ready.new.set(true);
        else ready.new.set(false);
        void create.opening(adding).then((lead) => {
          if (!still()) return;
          if (lead) layout.go(lead === "/new/key" ? "/new/key?join=1" : lead, { replace: true });
          else ready.new.set(true);
        });
        break;
      }
      case PAGES.receive:
        if (at.from !== undefined && !ours(at.from)) {
          madeFrom = at.from;
          saveReturnTo(at.from);
        }
        break;
      case PAGES.ways:
        layout.go("/receive", { replace: true });
        break;
      case PAGES.key: {
        const fromNew = at.from?.split(/[?#]/)[0] === "/new" || new URLSearchParams(at.search).get("join") === "1";
        if (fromNew) madeFrom = readReturnTo() ?? madeFrom;
        after = at.from === `/${UPGRADE}` ? `/${UPGRADE}` : fromNew ? madeFrom : "/";
        upgradedKey.set(at.from === `/${UPGRADE}`);
        joiningKey.set(fromNew);
        const snap = person.person.getSnapshot();
        if (snap?.recovery === "unsaved" && person.recoveryKey() !== undefined) {
          ready.key.set(true);
        } else {
          ready.key.set(false);
          void keysRead.then(() => {
            if (!still()) return;
            if (person.person.getSnapshot()?.recovery !== "unsaved") layout.go(after, { replace: true });
            else ready.key.set(true);
          });
        }
        break;
      }
      case PAGES.join:
        ready.join.set(false);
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
      case PAGES.give: {
        const handed = identity.takeHandedCode();
        ready.give.set(false);
        void identity.load().then((held) => {
          if (!still()) return;
          if (!held && handed === undefined) return layout.go("/");
          open = giver.start(handed);
          ready.give.set(true);
        });
        break;
      }
      case PAGES.link: {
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

  const upgradable = cell(upgradePage(ctx));
  ctx.effect(
    () =>
      ctx.slots.subscribe("main", () => {
        upgradable.set(upgradePage(ctx));
        identity.toUpgrade();
      }),
    "ui-identity.upgrade",
  );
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
    enter: (address) => layout.go(address, { replace: true }),
  };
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
    read: async (file) => (await import("@pol/qr")).readImage(file),
  };
  const keyFace: KeyFace = {
    ...chrome,
    hooks: { person: person.person, ready: ready.key, upgraded: upgradedKey, joining: joiningKey },
    recoveryKey: person.recoveryKey,
    confirm: person.confirm,
    done: () => {
      if (joiningKey.getSnapshot()) layout.go("/new/join");
      else if (!ours(after) && after !== `/${UPGRADE}` && person.person.getSnapshot()?.did !== identity.bootedDid()) identity.enter(after);
      else layout.go(after);
    },
    copy,
    paste,
    sheet,
  };
  const finishEnter = (explicit?: string): void => {
    if (explicit !== undefined && explicit !== "/") {
      identity.enter(explicit);
      return;
    }
    const pendingInvite = passport()?.heldInvite?.("");
    const saved = consumeReturnTo();
    const fallback = madeFrom !== "/" && madeFrom !== "/passport" ? madeFrom : "/";
    const target = pendingInvite ? "/passport" : saved && saved !== "/passport" ? saved : fallback;
    madeFrom = "/";
    identity.enter(target);
  };

  const joining = withSaid(
    {
      ask: async (note?: string): Promise<Standing> => {
        if (unmountedNewAccount()) {
          const now = await identity.joinDirect(note, admitMode.getSnapshot());
          standing.set(now);
          return now;
        }
        const ask = passport()?.ask;
        const now = ask ? await ask(note) : "none";
        heldInvite.set(passport()?.heldInvite?.() ?? null);
        standing.set(now);
        return now;
      },
      claimHeld: async (): Promise<Standing> => {
        const claim = passport()?.claimHeld;
        const now = claim ? await claim() : "none";
        heldInvite.set(passport()?.heldInvite?.() ?? null);
        standing.set(now);
        return now;
      },
    },
    "pol-identity",
  );
  const joinFace: JoinFace = {
    ...chrome,
    hooks: { person: person.person, ready: ready.join, standing, heldInvite, admitMode },
    ask: joining.ask,
    claimHeld: joining.claimHeld,
    invite: "/passport",
    leave: () => finishEnter(),
  };
  const receiveFace: ReceiveFace = {
    ...chrome,
    ...net,
    hooks: { upgradable, accounts: person.accounts, ...netHooks },
    switchAccount: person.switchAccount,
    removeAccount: person.removeAccount,
  };
  const scanFace: ScanFace = {
    ...chrome,
    hooks: { receiving: receiver.receiving, said: receiver.said },
    again: receiver.again,
    yes: receiver.yes,
    no: receiver.no,
    enter: (address) => finishEnter(address),
    copy,
    now: Date.now,
  };
  const recovering = withSaid({ find: recover.find, recover: recover.recover }, "pol-identity");
  const recoverFace: RecoverFace = {
    ...chrome,
    ...net,
    hooks: netHooks,
    check: recover.check,
    find: recovering.find,
    recover: recovering.recover,
    readSheet: sheet.read,
    enter: (address) => finishEnter(address),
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
  at(PAGES.new, "/new", () => t("注册"));
  at(PAGES.receive, "/receive", () => words.kernel("登录"));
  at(PAGES.add, "/receive/add", () => t("添加账户"));
  at(PAGES.ways, "/receive/ways", () => words.kernel("登录"));
  at(PAGES.give, "/give", () => t("连接新设备"));
  at(PAGES.scan, "/receive/scan", () => words.kernel("登录"));
  at(PAGES.recover, "/recover", () => words.kernel("登录"));
  at(PAGES.key, "/new/key", () => (joiningKey.getSnapshot() ? t("注册") : words.kernel("恢复密钥")));
  at(PAGES.join, "/new/join", () => t("注册"));
  at(PAGES.done, "/new/done", () => t("注册"));
  at(PAGES.link, "/link", () => t("连接新设备"));
  at(PAGES.login, "/login", () => words.kernel("登录"));
  const locale = "pol-identity";
  ctx.slots.register({ name: "main", key: PAGES.new, locale, inject: () => createFace }, CreatePage);
  ctx.slots.register({ name: "main", key: PAGES.receive, locale, inject: () => receiveFace }, ReceivePage);
  ctx.slots.register({ name: "main", key: PAGES.add, locale, inject: () => receiveFace }, AddAccountPage);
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

  const meFace: MeFace = {
    hooks: { person: person.person, accounts: person.accounts, open: identity.meOpen, ...netHooks },
    switchAccount: person.switchAccount,
    signOut: person.signOut,
    close: () => identity.closeMe(),
    words,
  };
  ctx.effect(() => layout.panelInfo.subscribe(() => identity.closeMe()), "ui-identity.me");
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.me", locale, inject: () => meFace }, MeSheet),
  );
  const card: SaveCardFace = { hooks: { person: person.person }, save: () => layout.go("/new/key"), words };
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.save", locale, inject: () => card }, SaveCard),
  );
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
    signOut: person.signOut,
    removeAccount: (force) => person.removeAccount(undefined, force),
    copy,
    paste,
    sheet,
    words,
    garden: () => layout.go(layout.addressOf("garden")),
  };
  ctx.slots.inject("hall.section", () =>
    ctx.slots.register({ name: "hall.section", id: "identity", order: 0, locale, inject: () => sectionFace }, IdentitySection),
  );
}

export async function apply(ctx: Context, config: IdentityConfig): Promise<void> {
  await ctx.plugin(Identity, config);
  ctx.inject(["slots", "layout", "locale", "uiIdentity"], register);
}
