import type { ActionOutcome } from "@pol/app-kit";
import { decodedRest } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import { bindCommands, defineStore } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import type {} from "../model.ts";
import { copy, save } from "./browser.ts";
import { kindOf } from "./kinds.ts";
import type { LogFace, LogPage as LogPageComponent, LogProps, LogUi } from "./page.tsx";

export const inject = ["slots", "layout", "model.log"];

const KEY = "app-log";
const PAGE = 200;
const LOG_TITLE_CTX = { $ctx: "Page title: all signed records on this device" } as const;

type IdleHost = {
  readonly requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
  readonly cancelIdleCallback?: (id: number) => void;
};

function scheduleIdle(cb: () => void): () => void {
  let off = false;
  let t: ReturnType<typeof setTimeout> | undefined;
  let id: number | undefined;
  const h = globalThis as IdleHost;
  const run = (): void => {
    if (off) return;
    const d = typeof document !== "undefined" ? document.documentElement.dataset : undefined;
    if (d?.polBoot && d.polReady !== "1") {
      t = setTimeout(run, 200);
      return;
    }
    if (typeof h.requestIdleCallback === "function") id = h.requestIdleCallback(() => !off && cb(), { timeout: 2_000 });
    else t = setTimeout(() => !off && cb(), 50);
  };
  t = setTimeout(run, 0);
  return () => {
    off = true;
    if (t !== undefined) clearTimeout(t);
    if (id !== undefined) h.cancelIdleCallback?.(id);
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

function logStore() {
  return defineStore({
    init: (): LogUi => ({ type: "", limit: PAGE }),
    actions: {
      pick(state, type: string) {
        state.type = type;
        state.limit = PAGE;
      },
      drop(state) {
        state.type = "";
      },
      more(state) {
        state.limit += PAGE;
      },
    },
  });
}

async function unwrap<T>(call: Promise<ActionOutcome<T>>): Promise<T> {
  const res = await call;
  if (res.ok) return res.data;
  throw new Error(res.error.messageKey);
}

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.log"];
  const cmds = bindCommands(model.commands, "log");
  const scrolled = { list: 0, frame: 0 };
  const face = (): LogFace => ({
    hooks: model.sources,
    kindOf,
    scrolled,
    json: async (id) => {
      const res = await cmds.inspect({ id });
      if (!res.ok) return undefined;
      const parsed: unknown = JSON.parse(res.data.json);
      return parsed;
    },
    check: () => unwrap(cmds.verify()),
    give: async () => {
      await unwrap(cmds.transfer({ direction: "give" }));
    },
    take: async () => {
      await unwrap(cmds.transfer({ direction: "take" }));
    },
    importText: (text) => unwrap(cmds.import({ text })),
    importFile: async (file) => unwrap(cmds.import({ text: await file.text() })),
    exportFile: async (kind, name) => save(name, (await unwrap(cmds.export({ kind }))).text),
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
