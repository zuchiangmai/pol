import { passportAt } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import type { EntryProps } from "@pol/ui";
import type {} from "@pol/ui-identity";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import type {} from "../index.ts";
import type { PassportFace, PassportPage as PassportPageComponent, pass } from "./booklet.tsx";
import type { browser as browserValue } from "./browser.ts";

export const inject = ["slots", "layout", "model.passport", "passport"];

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "passport.garden": { kind: "list"; scope: "root"; owner: { readonly sub: string } };
  }
}

const KEY = "app-passport";
const HANDING = "app-passport.handing";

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

const JOIN_HERE_PATH = /^\/(?:passport\/)?join\/?$/;
const AT_INVITE_PATH = /^(?:\/[^/?#]+)?\/@[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])\/?$/i;
const SHORT_OR_LEGACY_SECRET = /^(?:[^.]+\.[A-Za-z0-9_-]{22,64}|[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43}|[0-9a-f]{32}|[0-9a-f]{64})$/i;
const PLAIN_ANCHOR_SLUG = /^[a-z]+(?:[-_][a-z0-9]+)*$/;

const isJoinInvite = (at: PanelInfo): boolean =>
  passportAt({ pathname: at.path, hash: at.hash }).invite !== undefined || (JOIN_HERE_PATH.test(at.path) && at.hash.length > 1);

const isHandleInvite = (at: PanelInfo): boolean => {
  if (!AT_INVITE_PATH.test(at.path) || at.hash.length <= 1) return false;
  let token: string;
  try {
    token = decodeURIComponent(at.hash.slice(1));
  } catch {
    return false;
  }
  if (PLAIN_ANCHOR_SLUG.test(token) && !/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/.test(token)) return false;
  return SHORT_OR_LEGACY_SECRET.test(token);
};

const targetsPassport = (at: PanelInfo): boolean =>
  at.activePanelId === KEY ||
  at.activePanelId === HANDING ||
  at.path === "/passport" ||
  at.path === "/join" ||
  at.path.startsWith("/passport/") ||
  isHandleInvite(at);

function PassportFrame(props: Pick<EntryProps<"main", object>, "renderFactorySlot">, body?: ReactNode): ReactNode {
  const title = domain("passport")("Passport");
  const bar = props.renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-passport", color: "blue" } } });
  const line = props.renderFactorySlot("city.line", {});
  return createElement("div", { className: "ppf" }, bar, line, body ?? null);
}

function Handing(props: EntryProps<"main", object>): ReactNode {
  const title = domain("passport")("Passport");
  return PassportFrame(props, createElement(PageSkeleton, { label: title }));
}

function PendingPassport(
  props: Pick<EntryProps<"main", object>, "renderFactorySlot"> & { readonly onNeed?: (() => void) | undefined },
): ReactNode {
  const { onNeed } = props;
  useEffect(() => {
    onNeed?.();
  }, [onNeed]);
  return PassportFrame(props);
}

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.passport"];
  const words = {
    passport: domain("passport"),
    os: domain("os"),
    kernel: domain("kernel"),
  };
  const layout = ctx.layout;
  layout.page({
    key: KEY,
    exact: ["/passport", "/join"],
    prefixes: ["/passport/"],
    title: () => words.passport("Passport"),
    wide: true,
    draws: (at) => [{ key: isJoinInvite(at) ? HANDING : KEY, sub: "" }],
  });

  let loaded: typeof PassportPageComponent | undefined;
  let loadedBrowser: typeof browserValue | undefined;
  let widget: typeof pass | undefined;
  let loading: Promise<void> | undefined;
  let mainOpen = false;
  let offPage: (() => void) | undefined;

  const face = (): PassportFace => {
    if (!loadedBrowser) throw new Error(words.passport("Passport"));
    return {
      ...loadedBrowser,
      hooks: model.sources,
      words,
      code: model.code,
      claim: model.claim,
      settle: model.settle,
      ask: model.ask,
      take: model.take,
      turned: model.turned,
      giveCode: (code) => ctx.get("uiIdentity")?.giveCode(code) ?? false,
      prepareDraft: (handle) => ctx.get("uiIdentity")?.create.prepareDraft(handle) ?? Promise.resolve(undefined),
      makePreparedCard: (draft, handle) => ctx.get("uiIdentity")?.makePreparedCard(draft, handle) ?? Promise.resolve(undefined),
      claimWithNewPassport: async (handle, key, nick) => {
        const id = ctx.get("uiIdentity");
        if (!id) throw new Error(words.passport("Passport"));
        return id.claimWithNewPassport(handle, key, nick);
      },
      signInWithKey: async (account, key) => {
        const id = ctx.get("uiIdentity");
        if (!id) throw new Error(words.kernel("Sign In"));
        return id.signInWithKey(account, key);
      },
      signInWithSheet: async (file) => {
        const id = ctx.get("uiIdentity");
        if (!id) throw new Error(words.kernel("Sign In"));
        return id.signInWithSheet(file);
      },
      enterCity: (address) => {
        const id = ctx.get("uiIdentity");
        if (id) id.enter(address ?? "/");
        else layout.go(address ?? "/", { replace: true });
      },
      bootedDid: () => ctx.get("uiIdentity")?.bootedDid(),
      readCityError: (city) => model.sources.booklet.getSnapshot().pages.find((p) => p.city === city)?.error ?? "",
    };
  };

  const onNeed = (): void => {
    void ensureLoaded();
  };

  const registerPage = (): void => {
    if (!mainOpen || !ctx.fiber.uid) return;
    offPage?.();
    offPage = undefined;
    offPage =
      loaded && loadedBrowser
        ? ctx.slots.register(
            {
              name: "main",
              key: KEY,
              locale: "pol-passport",
              children: { "passport.garden": { kind: "list", scope: "root" } },
              inject: face,
            },
            loaded,
          )
        : ctx.slots.register({ name: "main", key: KEY, locale: "pol-passport", inject: () => ({ onNeed }) }, PendingPassport);
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded && loadedBrowser) return Promise.resolve();
    loading ??= Promise.all([import("./booklet.tsx"), import("./browser.ts")])
      .then(([mod, br]) => {
        loaded = mod.PassportPage;
        loadedBrowser = br.browser;
        widget = mod.pass;
        registerPage();
      })
      .catch((err: unknown) => ctx.logger("passport").warn(err))
      .finally(() => {
        loading = undefined;
      });
    return loading;
  };

  ctx.slots.inject("main", () => {
    mainOpen = true;
    registerPage();
    return () => {
      mainOpen = false;
      offPage?.();
      offPage = undefined;
    };
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: HANDING }, Handing));

  let handing = false;
  const hand = (): void => {
    const at = layout.panelInfo.getSnapshot();
    if (targetsPassport(at)) void ensureLoaded();
    const onJoin = at.activePanelId === KEY && isJoinInvite(at);
    const onHandle = isHandleInvite(at);
    if (handing || (!onJoin && !onHandle)) return;
    handing = true;
    let next: string | undefined = onJoin ? "/passport" : undefined;
    void ctx.passport
      .joinWith(`${at.path}${at.hash}`)
      .then((taken) => {
        if ("error" in taken) return;
        const welcome = ctx.passport.heldInvite?.(taken.city)?.reserved !== undefined;
        next = welcome ? "/passport/welcome" : "/passport";
      })
      .catch((err: unknown) => ctx.logger("passport").warn(err))
      .finally(() => {
        handing = false;
        if (next !== undefined) layout.go(next, { replace: true });
      });
  };
  ctx.effect(() => layout.panelInfo.subscribe(hand), "passport.handing");
  ctx.effect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    const idle = scheduleIdle(
      () =>
        void ensureLoaded().then(() => {
          if (!gone && widget) stop = widget(ctx);
        }),
    );
    return () => {
      gone = true;
      idle();
      stop?.();
    };
  }, "passport.preload");
  ctx.on("link/state", (state) => {
    if (state === "up" && !loaded && targetsPassport(layout.panelInfo.getSnapshot())) void ensureLoaded();
  });
  hand();
  if (targetsPassport(layout.panelInfo.getSnapshot())) await ensureLoaded();
}
