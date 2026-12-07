import { passportAt } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import type { EntryProps } from "@pol/ui";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import type {} from "../index.ts";
import type { PassportPage as PassportPageComponent, pass } from "./booklet.tsx";
import type { passportFace } from "./browser.ts";

export const inject = ["slots", "layout", "model.passport"];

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
  let off = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idleId: number | undefined;
  const host = globalThis as IdleHost;
  const run = (): void => {
    if (off) return;
    if (typeof document !== "undefined" && document.documentElement.dataset.polBoot && document.documentElement.dataset.polReady !== "1") {
      timer = setTimeout(run, 200);
      return;
    }
    if (typeof host.requestIdleCallback === "function") idleId = host.requestIdleCallback(() => !off && cb(), { timeout: 2_000 });
    else timer = setTimeout(() => !off && cb(), 50);
  };
  timer = setTimeout(run, 0);
  return () => {
    off = true;
    clearTimeout(timer);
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
  return PassportFrame(props, createElement(PageSkeleton, { label: domain("passport")("Passport") }));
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

interface LoadedPassport {
  readonly Page: typeof PassportPageComponent;
  readonly face: ReturnType<typeof passportFace>;
  readonly widget: typeof pass;
}

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.passport"];
  const layout = ctx.layout;
  layout.page({
    key: KEY,
    exact: ["/passport", "/join"],
    prefixes: ["/passport/"],
    title: () => domain("passport")("Passport"),
    wide: true,
    draws: (at) => [{ key: isJoinInvite(at) ? HANDING : KEY, sub: "" }],
  });

  let loaded: LoadedPassport | undefined;
  let loading: Promise<void> | undefined;
  let mainOpen = false;
  let offPage: (() => void) | undefined;

  const onNeed = (): void => {
    void ensureLoaded();
  };

  const registerPage = (): void => {
    if (!mainOpen || !ctx.fiber.uid) return;
    offPage?.();
    offPage = undefined;
    offPage = loaded
      ? ctx.slots.register(
          {
            name: "main",
            key: KEY,
            locale: "pol-passport",
            children: { "passport.garden": { kind: "list", scope: "root" } },
            inject: loaded.face,
          },
          loaded.Page,
        )
      : ctx.slots.register({ name: "main", key: KEY, locale: "pol-passport", inject: () => ({ onNeed }) }, PendingPassport);
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= Promise.all([import("./booklet.tsx"), import("./browser.ts")])
      .then(([mod, br]) => {
        loaded = { Page: mod.PassportPage, face: br.passportFace(ctx, model), widget: mod.pass };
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
    void model.commands.joinWith
      .run({ code: `${at.path}${at.hash}` })
      .then((res) => {
        if (!res.ok) return;
        next = res.data.reserved !== undefined ? "/passport/welcome" : "/passport";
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
          if (!gone && loaded) stop = loaded.widget(ctx);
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
