import type { MainProps } from "@pol/ui";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import type {} from "../model.ts";
import type { PushPage as PushPageComponent, pushFace, pushStore } from "./page.tsx";

export const inject = ["slots", "layout", "locale", "model.push"];

const KEY = "push";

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

const targetsPush = (at: PanelInfo): boolean => at.activePanelId === KEY || at.path === "/push" || at.path === "/push/";

function PendingPush(props: MainProps<object, "pol-push"> & { readonly onNeed?: () => void }): ReactNode {
  const { onNeed } = props;
  useEffect(() => {
    onNeed?.();
  }, [onNeed]);
  const bar = props.renderFactorySlot("city.bar", {
    title: props.t("Publish"),
    picture: { art: "stoa", ground: "kiln" },
    goBack: "/workshop",
  });
  const line = props.renderFactorySlot("city.line", {});
  return createElement("div", { className: "frame push-frame" }, bar, line);
}

interface LoadedPush {
  readonly Page: typeof PushPageComponent;
  readonly face: ReturnType<typeof pushFace>;
  readonly store: ReturnType<typeof pushStore>;
}

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.push"];
  const own = ctx.locale.bind("pol-push") as (key: string) => string;
  ctx.layout.page({ key: KEY, exact: ["/push"], title: () => own("Publish"), wide: true });

  let loaded: LoadedPush | undefined;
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
      ? ctx.slots.register({ name: "main", key: KEY, locale: "pol-push", store: loaded.store, inject: loaded.face }, loaded.Page)
      : ctx.slots.register({ name: "main", key: KEY, locale: "pol-push", inject: () => ({ onNeed }) }, PendingPush);
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= import("./page.tsx")
      .then((mod) => {
        loaded = { Page: mod.PushPage, face: mod.pushFace(ctx, model), store: mod.pushStore() };
        registerPage();
      })
      .catch(() => undefined)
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
  ctx.effect(
    () =>
      ctx.layout.panelInfo.subscribe(() => {
        if (targetsPush(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
      }),
    "app-push.route",
  );
  ctx.effect(() => scheduleIdle(() => void ensureLoaded()), "app-push.preload");
  ctx.on("link/state", (state) => {
    if (state === "up" && !loaded && targetsPush(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
  });
  if (targetsPush(ctx.layout.panelInfo.getSnapshot())) await ensureLoaded();
}
