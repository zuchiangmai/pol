import { decodedRest } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import type {} from "../model.ts";
import { copy, save } from "./browser.ts";
import { type LogFace, type LogProps, logStore } from "./face.ts";
import { kindOf } from "./kinds.ts";
import type { LogPage as LogPageComponent } from "./page.tsx";

export const inject = ["slots", "layout", "model.log"];

const KEY = "app-log";
const LOG_TITLE_CTX = { $ctx: "Page title: all signed records on this device" } as const;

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

const targetsLog = (at: PanelInfo): boolean =>
  at.activePanelId === KEY || at.path === "/settings/log" || at.path.startsWith("/settings/log/");

function PendingLog(props: LogProps & { readonly onNeed?: () => void }): ReactNode {
  const { onNeed } = props;
  useEffect(() => {
    onNeed?.();
  }, [onNeed]);
  const title = props.t("Signed Records", LOG_TITLE_CTX);
  const bar = props.renderFactorySlot("city.bar", { title, picture: { art: "stele" }, goBack: true });
  const line = props.renderFactorySlot("city.line", {});
  return createElement("div", { className: "frame" }, createElement("div", { className: "lg" }, bar, line));
}

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.log"];
  const actions = withSaid(
    {
      json: model.json,
      check: model.check,
      exportText: model.exportText,
      importText: model.importText,
      give: model.give,
      take: model.take,
    },
    "log",
  );
  const scrolled = { list: 0, frame: 0 };
  const face = (): LogFace => ({
    hooks: model.sources,
    kindOf,
    scrolled,
    json: actions.json,
    check: actions.check,
    give: actions.give,
    take: actions.take,
    importText: actions.importText,
    importFile: async (file) => actions.importText(await file.text()),
    exportFile: async (kind, name) => save(name, await actions.exportText(kind)),
    copy,
  });
  const store = logStore();
  const tVault = domain("pol-vault");
  ctx.layout.page({
    key: KEY,
    exact: ["/settings/log"],
    prefixes: ["/settings/log/"],
    title: () => tVault("Signed Records"),
    wide: true,
    draws: (at) => [{ key: KEY, sub: decodedRest(at.rest) }],
  });

  let loaded: typeof LogPageComponent | undefined;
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
      ? ctx.slots.register({ name: "main", key: KEY, locale: "log", store, inject: face }, loaded)
      : ctx.slots.register({ name: "main", key: KEY, locale: "log", store, inject: () => ({ ...face(), onNeed }) }, PendingLog);
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= import("./page.tsx")
      .then((mod) => {
        loaded = mod.LogPage;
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
        if (targetsLog(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
      }),
    "app-log.route",
  );
  ctx.effect(() => scheduleIdle(() => void ensureLoaded()), "app-log.preload");
  ctx.on("link/state", (state) => {
    if (state === "up" && !loaded && targetsLog(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
  });
  if (targetsLog(ctx.layout.panelInfo.getSnapshot())) await ensureLoaded();
}
