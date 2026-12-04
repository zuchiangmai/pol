import { describe } from "@pol/locale/perm";
import { withSaid } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import type {} from "../model.ts";
import { pushStore } from "./draft.ts";
import { DOMAINS, type PushFace, type PushProps, type Say } from "./face.ts";
import type { PushPage as PushPageComponent } from "./page.tsx";

export const inject = ["slots", "layout", "locale", "model.push"];

const KEY = "push";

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

const targetsPush = (at: PanelInfo): boolean => at.activePanelId === KEY || at.path === "/push" || at.path === "/push/";

function PendingPush(props: PushProps & { readonly onNeed?: () => void }): ReactNode {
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

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.push"];
  const words = Object.fromEntries(DOMAINS.map((d) => [d, ctx.locale.bind(d) as Say])) as PushFace["words"];
  const own = ctx.locale.bind("pol-push") as Say;
  const actions = withSaid({ publish: model.publish, release: model.release, withdraw: model.withdraw }, "pol-push");
  const face = (): PushFace => ({
    hooks: model.sources,
    words,
    describe,
    host: globalThis.location?.host ?? "",
    readFile: async (file) => model.inspect({ name: file.name, size: file.size, text: await file.text() }),
    ...actions,
  });
  ctx.layout.page({ key: KEY, exact: ["/push"], title: () => own("Publish"), wide: true });
  const store = pushStore();

  let loaded: typeof PushPageComponent | undefined;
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
      ? ctx.slots.register({ name: "main", key: KEY, locale: "pol-push", store, inject: face }, loaded)
      : ctx.slots.register({ name: "main", key: KEY, locale: "pol-push", store, inject: () => ({ ...face(), onNeed }) }, PendingPush);
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= import("./page.tsx")
      .then((mod) => {
        loaded = mod.PushPage;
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
