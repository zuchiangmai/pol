import { unwrapOutcome } from "@pol/app-kit";
import { cell, type Source } from "@pol/app-kit/source";
import type { ActionOutcome } from "@pol/contract/outcome";
import type { RegistrationStatus } from "@pol/device";
import { bindCommands, withSaid } from "@pol/ui/helpers";
import type { LayoutService } from "@pol/ui-layout";
import type { Context } from "cordis";
import { type ReactNode, useEffect } from "react";
import { isHandle } from "../create.ts";
import { UiIdentityService as Identity, type UiIdentityService, UPGRADE, upgradePage } from "../index.ts";
import { storageKeeper } from "../keeper.ts";
import type { IdentityConfig } from "../model.ts";
import { consumeReturnTo, isEmbeddedBrowser, readReturnTo, saveReturnTo } from "../start.ts";
import { askWhenNeeded } from "./asker.ts";
import type { CityLoginFace } from "./city.tsx";
import type { CreateFace } from "./create.tsx";
import type { GiveFace } from "./give.tsx";
import type { HeldCityInvite, JoinFace, Standing } from "./join.tsx";
import type { SheetTools } from "./keeping.tsx";
import type { KeyFace } from "./key.tsx";
import type { LoginFace } from "./login.tsx";
import { type MeFace, MeSheet } from "./me.tsx";
import type { Chrome, Net, NetHooks, Say, Words } from "./page.tsx";
import type { ReceiveFace, ScanFace } from "./receive.tsx";
import type { RecoverFace } from "./recover.tsx";
import { registerWhenMissing } from "./registerer.ts";
import type * as RoutesModule from "./routes.ts";
import { HOME, SaveCard, type SaveCardFace } from "./save-card.tsx";
import type { IdentitySection as IdentitySectionComponent, SectionFace } from "./section.tsx";
import { canShareSheet, shareSheet, sheetImage } from "./sheet.ts";
import { VerifyCard, type VerifyFace } from "./verify.tsx";

interface IdleHost {
  readonly requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
  readonly cancelIdleCallback?: (id: number) => void;
}

function scheduleIdle(cb: () => void): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idleId: number | undefined;
  const host = globalThis as IdleHost;
  const run = (): void => {
    if (cancelled) return;
    if (typeof document !== "undefined") {
      const root = document.documentElement;
      if (root.dataset.polBoot && root.dataset.polReady !== "1") {
        timer = setTimeout(run, 200);
        return;
      }
    }
    if (typeof host.requestIdleCallback === "function") {
      idleId = host.requestIdleCallback(
        () => {
          idleId = undefined;
          if (!cancelled) cb();
        },
        { timeout: 2_000 },
      );
    } else {
      timer = setTimeout(() => {
        timer = undefined;
        if (!cancelled) cb();
      }, 50);
    }
  };
  timer = setTimeout(run, 0);
  return () => {
    cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
    if (idleId !== undefined) host.cancelIdleCallback?.(idleId);
  };
}

function PendingSurface({ onNeed }: { readonly onNeed: () => void }): ReactNode {
  useEffect(() => {
    onNeed();
  }, [onNeed]);
  return null;
}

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
  city: "shell.receive-city",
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
  "/receive/city",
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
  heldInvite?(city?: string): (HeldCityInvite & { readonly reserved?: { readonly name: string; readonly card: string } }) | undefined;
  claimHeld?(city?: string): Promise<Standing>;
  admission?(city?: string): Promise<"open" | "manual">;
}

const appName = (): string | undefined =>
  globalThis.document?.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content") || undefined;

function register(ctx: Context): void {
  const identity = ctx.uiIdentity as UiIdentityService;
  const layout = ctx.layout as LayoutService;
  const { person, create, receiver, giver, sameGiver, sameReceiver, recover } = identity;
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
  const reserved = cell("");
  const reservedCard = cell("");
  const readReserved = (): void => {
    const held = passport()?.heldInvite?.()?.reserved;
    reserved.set(held?.name ?? "");
    reservedCard.set(held?.card ?? "");
  };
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
  let after = "/";
  let madeFrom = "/";

  let open: (() => void) | undefined;
  let seen = "";
  let active = true;
  ctx.effect(
    () => () => {
      active = false;
    },
    "ui-identity.alive",
  );
  const keeper = storageKeeper(globalThis.navigator?.storage);

  const arrive = (): void => {
    const at = layout.panelInfo.getSnapshot();
    if (identity.toUpgrade()) return;
    const visit = `${at.move} ${at.activePanelId} ${at.search}`;
    if (visit === seen) return;
    seen = visit;
    const still = (): boolean => {
      const now = layout.panelInfo.getSnapshot();
      return `${now.move} ${now.activePanelId} ${now.search}` === visit;
    };
    open?.();
    open = undefined;
    const skipKeysRead = at.activePanelId === HOME && identity.canSkipBootKeyRead();
    const keysRead = skipKeysRead
      ? Promise.resolve()
      : person.readKeys().then(
          () => {
            if (!active) return;
            keeper.held(person.person.getSnapshot() !== undefined || person.accounts.getSnapshot().length > 0);
            identity.toUpgrade();
          },
          () => undefined,
        );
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
        readReserved();
        void create.opening(adding).then((lead) => {
          if (!still()) return;
          readReserved();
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
          if (!passport() || now === "resident" || now === "waiting") layout.go("/new/done", { replace: true });
          else ready.join.set(true);
        });
        break;
      case PAGES.done:
        void readStanding();
        break;
      case PAGES.scan:
        open = receiver.start();
        break;
      case PAGES.city:
        open = sameReceiver.start();
        break;
      case PAGES.give: {
        const handed = identity.takeHandedCode();
        ready.give.set(false);
        void identity.load().then((held) => {
          if (!still()) return;
          if (!held && handed === undefined) return layout.go("/", { replace: true });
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
        open = sameGiver.start();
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

  const createFace: CreateFace = {
    ...chrome,
    ...net,
    hooks: { person: person.person, ready: ready.new, reserved, reservedCard, ...netHooks },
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
          title: t("Recovery sheet"),
          account: t("Account"),
          key: words.kernel("Recovery key"),
          warning: t("Use it to get your identity back on a new device. Anyone who has it can use your identity. Never send it to anyone."),
        },
      }),
    fileName: (p) => `${t("Recovery sheet")}-${cityName()}-${p.handle ?? p.name ?? p.did.slice(-6)}.png`,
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
    leave: (address) => finishEnter(address),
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
    saveNickname: (nick) => identity.saveNickname(nick),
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
    saveNickname: (nick) => identity.saveNickname(nick),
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
  const cityFace: CityLoginFace = {
    ...chrome,
    ...net,
    hooks: { same: sameReceiver.state, said: sameReceiver.said, ...netHooks },
    find: sameReceiver.find,
    open: sameReceiver.open,
    backToEnter: sameReceiver.backToEnter,
    enter: (address) => finishEnter(address),
    saveNickname: (nick) => identity.saveNickname(nick),
  };
  const loginFace: LoginFace = {
    ...chrome,
    hooks: { asked: sameGiver.asked },
    select: sameGiver.select,
    give: () => void sameGiver.give(),
    refuse: sameGiver.refuse,
  };
  const at = (key: string, exact: string, title: () => string): void => void layout.page({ key, exact: [exact], title });
  at(PAGES.new, "/new", () => t("Sign Up"));
  at(PAGES.receive, "/receive", () => words.kernel("Sign In"));
  at(PAGES.add, "/receive/add", () => t("Add Account"));
  at(PAGES.ways, "/receive/ways", () => words.kernel("Sign In"));
  at(PAGES.give, "/give", () => t("Connect New Device"));
  at(PAGES.scan, "/receive/scan", () => words.kernel("Sign In"));
  at(PAGES.city, "/receive/city", () => words.kernel("Sign In"));
  at(PAGES.recover, "/recover", () => words.kernel("Sign In"));
  at(PAGES.key, "/new/key", () => (joiningKey.getSnapshot() ? t("Sign Up") : words.kernel("Recovery key")));
  at(PAGES.join, "/new/join", () => t("Sign Up"));
  at(PAGES.done, "/new/done", () => t("Sign Up"));
  at(PAGES.link, "/link", () => t("Connect New Device"));
  at(PAGES.login, "/login", () => words.kernel("Sign In"));
  const locale = "pol-identity";
  let routesMod: typeof RoutesModule | undefined;
  let routesLoading: Promise<void> | undefined;
  let offPages: (() => void)[] = [];
  const clearPages = (): void => {
    for (const off of offPages) off();
    offPages = [];
  };
  const onNeedRoutes = (): void => {
    void ensureRoutesLoaded();
  };
  const registerPages = (): void => {
    if (!ctx.fiber.uid) return;
    clearPages();
    if (!routesMod) {
      offPages = Object.values(PAGES).map((key) =>
        ctx.slots.register({ name: "main", key, locale, inject: () => ({ onNeed: onNeedRoutes }) }, PendingSurface),
      );
      return;
    }
    const r = routesMod;
    offPages = [
      ctx.slots.register({ name: "main", key: PAGES.new, locale, inject: () => createFace }, r.CreatePage),
      ctx.slots.register({ name: "main", key: PAGES.receive, locale, inject: () => receiveFace }, r.ReceivePage),
      ctx.slots.register({ name: "main", key: PAGES.add, locale, inject: () => receiveFace }, r.AddAccountPage),
      ctx.slots.register({ name: "main", key: PAGES.ways, locale, inject: () => receiveFace }, r.WaysPage),
      ctx.slots.register({ name: "main", key: PAGES.give, locale, inject: () => giveFace }, r.GivePage),
      ctx.slots.register({ name: "main", key: PAGES.scan, locale, inject: () => scanFace }, r.ScanPage),
      ctx.slots.register({ name: "main", key: PAGES.city, locale, inject: () => cityFace }, r.CityLoginPage),
      ctx.slots.register({ name: "main", key: PAGES.recover, locale, inject: () => recoverFace }, r.RecoverPage),
      ctx.slots.register({ name: "main", key: PAGES.key, locale, inject: () => keyFace }, r.KeyPage),
      ctx.slots.register({ name: "main", key: PAGES.join, locale, inject: () => joinFace }, r.JoinPage),
      ctx.slots.register({ name: "main", key: PAGES.done, locale, inject: () => joinFace }, r.DonePage),
      ctx.slots.register({ name: "main", key: PAGES.link, locale, inject: () => giveFace }, r.LinkPage),
      ctx.slots.register({ name: "main", key: PAGES.login, locale, inject: () => loginFace }, r.LoginPage),
    ];
  };
  const ensureRoutesLoaded = (): Promise<void> => {
    if (routesMod) return Promise.resolve();
    routesLoading ??= import("./routes.ts")
      .then((mod) => {
        routesMod = mod;
        registerPages();
      })
      .catch(() => undefined)
      .finally(() => {
        routesLoading = undefined;
      });
    return routesLoading;
  };
  registerPages();
  ctx.effect(() => () => clearPages(), "ui-identity.pages");
  const targetsRoutes = (): boolean => ours(layout.panelInfo.getSnapshot().path);
  ctx.effect(
    () =>
      layout.panelInfo.subscribe(() => {
        if (targetsRoutes()) void ensureRoutesLoaded();
      }),
    "ui-identity.routes-preload",
  );
  if (targetsRoutes()) void ensureRoutesLoaded();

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

  const model = ctx.get("model.identity");
  const cmds = model ? bindCommands(model.commands, "pol-identity") : undefined;
  const cityArg = (): { readonly city?: string } => {
    const did = (ctx.get("uiCity") as { readonly did?: string } | undefined)?.did;
    return did && did !== "" ? { city: did } : {};
  };
  const runProfile = async <T>(call: Promise<ActionOutcome<T>>): Promise<void> => {
    await unwrapOutcome(call);
    await person.refresh();
  };
  const profileActions = cmds
    ? {
        saveNickname: (nickname: string) => runProfile(cmds.setProfile({ nickname, ...cityArg() })),
        saveAvatar: (bytes: Uint8Array, mime: string) =>
          runProfile(cmds.setProfile({ avatarBytes: bytes, avatarMime: mime, ...cityArg() })),
        clearAvatar: () => runProfile(cmds.setProfile({ clearAvatar: true, ...cityArg() })),
        saveHandle: (handle: string) => runProfile(cmds.claimHandle({ handle, ...cityArg() })),
      }
    : withSaid(
        {
          saveNickname: identity.profile.saveNickname,
          saveAvatar: identity.profile.saveAvatar,
          clearAvatar: identity.profile.clearAvatar,
          saveHandle: identity.profile.saveHandle,
        },
        "pol-identity",
      );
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
    saveNickname: profileActions.saveNickname,
    saveAvatar: profileActions.saveAvatar,
    clearAvatar: profileActions.clearAvatar,
    checkHandle: identity.profile.checkHandle,
    saveHandle: profileActions.saveHandle,
  };
  let sectionLoaded: typeof IdentitySectionComponent | undefined;
  let sectionLoading: Promise<void> | undefined;
  let sectionOpen = false;
  let offSection: (() => void) | undefined;
  const onNeedSection = (): void => {
    void ensureSectionLoaded();
  };
  const registerSection = (): void => {
    if (!sectionOpen || !ctx.fiber.uid) return;
    offSection?.();
    offSection = undefined;
    offSection = sectionLoaded
      ? ctx.slots.register(
          {
            name: "hall.section",
            id: "identity",
            order: 0,
            locale,
            children: { "app-hall.card": { kind: "list", scope: "root" } },
            inject: () => sectionFace,
          },
          sectionLoaded,
        )
      : ctx.slots.register(
          {
            name: "hall.section",
            id: "identity",
            order: 0,
            locale,
            inject: () => ({ onNeed: onNeedSection }),
          },
          PendingSurface,
        );
  };
  const ensureSectionLoaded = (): Promise<void> => {
    if (sectionLoaded) return Promise.resolve();
    sectionLoading ??= import("./section.tsx")
      .then((mod) => {
        sectionLoaded = mod.IdentitySection;
        registerSection();
      })
      .catch(() => undefined)
      .finally(() => {
        sectionLoading = undefined;
      });
    return sectionLoading;
  };
  ctx.slots.inject("hall.section", () => {
    sectionOpen = true;
    registerSection();
    return () => {
      sectionOpen = false;
      offSection?.();
      offSection = undefined;
    };
  });
  const targetsSettings = (): boolean => layout.panelInfo.getSnapshot().path.startsWith("/settings");
  ctx.effect(
    () =>
      layout.panelInfo.subscribe(() => {
        if (targetsSettings()) void ensureSectionLoaded();
      }),
    "ui-identity.section-preload",
  );
  if (targetsSettings()) void ensureSectionLoaded();
  ctx.effect(
    () =>
      scheduleIdle(() => {
        void ensureRoutesLoaded();
        void ensureSectionLoaded();
      }),
    "ui-identity.idle-preload",
  );
  ctx.on("link/state", (state) => {
    if (state !== "up") return;
    if (!routesMod && targetsRoutes()) void ensureRoutesLoaded();
    if (!sectionLoaded && targetsSettings()) void ensureSectionLoaded();
  });
}

export async function apply(ctx: Context, config: IdentityConfig): Promise<void> {
  await ctx.use(Identity, config);
  ctx.inject(["slots", "layout", "locale", "uiIdentity"], register);
}
