import { withSaid } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import { GUIDE } from "../guide.ts";
import type { GuideFace, UpgradePage as UpgradePageComponent } from "./guide.tsx";
import { createUpgradeWords } from "./words.ts";

export const inject = ["slots", "layout", "model.upgrade"];

const KEY_PATH = "/upgrade/key";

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

const trimmed = (path: string): string => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);
const isKeyPath = (path: string): boolean => trimmed(path) === KEY_PATH;
const targetsUpgrade = (at: PanelInfo): boolean => {
  if (at.activePanelId === GUIDE) return true;
  const path = trimmed(at.path);
  return path === "/upgrade" || path === KEY_PATH;
};

function PendingUpgrade(props: Parameters<typeof UpgradePageComponent>[0] & { readonly onNeed?: () => void }): ReactNode {
  const { onNeed } = props;
  useEffect(() => {
    onNeed?.();
  }, [onNeed]);
  const onKeyPath = isKeyPath(props.usePanelInfo((i) => i.path));
  const title = onKeyPath ? props.words.kernel("Sign In") : props.words["pol-identity"]("Upgrade Your Identity");
  const back = onKeyPath
    ? { label: props.words.os("Back"), go: () => props.go("/receive") }
    : { label: props.words.os("Back to Home"), go: () => props.go("/") };
  const bar = props.renderFactorySlot("city.bar", {
    title,
    picture: { art: "seal" },
    goBack: back.go,
    backLabel: back.label,
    flow: true,
  });
  const line = props.renderFactorySlot("city.line", {});
  return createElement("div", { className: "frame" }, createElement("div", { className: "v2page upg" }, bar, line));
}

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.upgrade"];
  const actions = withSaid({ readKey: model.readKey, begin: model.begin, setName: model.setName }, GUIDE);
  const words = createUpgradeWords();
  const face = (): GuideFace => ({
    hooks: { guide: model.sources.guide },
    words,
    readKey: actions.readKey,
    begin: actions.begin,
    checkName: model.checkName,
    setName: actions.setName,
    enter: () => {
      const identity = ctx.get("uiIdentity") as { enter?(address?: string): void } | undefined;
      if (identity?.enter) identity.enter("/");
      else ctx.layout.go("/");
    },
  });
  ctx.layout.page({
    key: GUIDE,
    exact: ["/upgrade", KEY_PATH],
    title: (path) => (isKeyPath(path) ? words.kernel("Sign In") : words["pol-identity"]("Upgrade Your Identity")),
    wide: true,
    draws: (at) => [{ key: GUIDE, sub: isKeyPath(at.path) ? "key" : "" }],
  });

  let loaded: typeof UpgradePageComponent | undefined;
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
      ? ctx.slots.register({ name: "main", key: GUIDE, locale: "pol-upgrade", inject: face }, loaded)
      : ctx.slots.register({ name: "main", key: GUIDE, locale: "pol-upgrade", inject: () => ({ ...face(), onNeed }) }, PendingUpgrade);
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= import("./guide.tsx")
      .then((mod) => {
        loaded = mod.UpgradePage;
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
        if (targetsUpgrade(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
      }),
    "upgrade.route",
  );
  ctx.effect(() => scheduleIdle(() => void ensureLoaded()), "upgrade.preload");
  ctx.on("link/state", (state) => {
    if (state === "up" && !loaded && targetsUpgrade(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
  });
  if (targetsUpgrade(ctx.layout.panelInfo.getSnapshot())) await ensureLoaded();
}
