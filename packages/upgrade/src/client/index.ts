import { unwrapCommands } from "@pol/app-kit";
import { bindCommands } from "@pol/ui/helpers";
import { scheduleIdle } from "@pol/ui-kit/host";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import { GUIDE } from "../guide.ts";
import type { GuideFace, UpgradePage as UpgradePageComponent } from "./guide.tsx";
import { createUpgradeWords } from "./words.ts";

export const inject = ["slots", "layout", "model.upgrade"];

const KEY_PATH = "/upgrade/key";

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
  const rawCmds = bindCommands(model.commands, GUIDE);
  const cmds = unwrapCommands(rawCmds);
  const words = createUpgradeWords();
  const face = (): GuideFace => ({
    hooks: { guide: model.sources.guide },
    words,
    readKey: async (text) => {
      const res = await rawCmds.readKey({ text });
      if (res.ok) return { id: res.data.id };
      return { refused: text.trim() === "" ? "empty" : "wrong" };
    },
    begin: async (id) => {
      await cmds.migrate({ id });
    },
    checkName: async (name) => (await cmds.checkName({ name })).status,
    setName: async (name) => {
      await cmds.setName({ name });
    },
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
