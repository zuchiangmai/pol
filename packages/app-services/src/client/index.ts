import type { ActionOutcome } from "@pol/app-kit";
import { bindCommands } from "@pol/ui/helpers";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import { type ServicesFace, ServicesNav, type ServicesProps } from "./nav.tsx";
import type { ServicesSection } from "./section.tsx";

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

function PendingServicesEntry(props: ServicesProps & { readonly onNeed?: () => void }): ReactNode {
  const { onNeed } = props;
  const needed = props.place === "pane" && props.section === "services";
  useEffect(() => {
    if (needed) onNeed?.();
  }, [needed, onNeed]);
  if (props.place === "nav") return createElement(ServicesNav, props);
  if (!needed) return null;
  return createElement(SectionSkeleton, { label: props.t("Services") });
}

export const inject = ["slots", "model.services"];

export function apply(ctx: Context): void {
  const model = ctx["model.services"];
  const cmds = bindCommands(model.commands, "pol-services");
  const unwrap = async <T>(call: Promise<ActionOutcome<T>>): Promise<T> => {
    const res = await call;
    if (res.ok) return res.data;
    throw new Error(res.error.messageKey);
  };
  const face = (): ServicesFace => ({
    hooks: model.sources,
    choose: async (service, source) => {
      await unwrap(cmds.choose(source === undefined ? { service } : { service, source }));
    },
    setKey: async (name, value) => {
      await unwrap(cmds.setKey({ name, value }));
    },
    deleteKey: async (name) => {
      await unwrap(cmds.deleteKey({ name }));
    },
    importEnv: async (text) => (await unwrap(cmds.importEnv({ text }))).imported,
    ...(model.configurePersonalAi
      ? {
          configurePersonalAi: async (input) => {
            await unwrap(cmds.configurePersonalAi(input));
          },
        }
      : {}),
    ...(model.clearPersonalAi
      ? {
          clearPersonalAi: async () => {
            await unwrap(cmds.clearPersonalAi());
          },
        }
      : {}),
  });

  let loaded: ((props: ServicesProps) => ReactNode) | undefined;
  let loading: Promise<void> | undefined;
  let slotOpen = false;
  let offSlot: (() => void) | undefined;

  const onNeed = (): void => {
    void ensureLoaded();
  };

  const registerSlot = (): void => {
    if (!slotOpen || !ctx.fiber.uid) return;
    offSlot?.();
    offSlot = undefined;
    offSlot = loaded
      ? ctx.slots.register({ name: "hall.section", id: "services", order: 10, locale: "pol-services", inject: face }, loaded)
      : ctx.slots.register(
          { name: "hall.section", id: "services", order: 10, locale: "pol-services", inject: () => ({ ...face(), onNeed }) },
          PendingServicesEntry,
        );
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= import("./section.tsx")
      .then((mod) => {
        const Section: typeof ServicesSection = mod.ServicesSection;
        loaded = function ReadyServicesEntry(props: ServicesProps): ReactNode {
          if (props.place === "nav") return createElement(ServicesNav, props);
          if (props.place !== "pane" || props.section !== "services") return null;
          return createElement(Section, props);
        };
        registerSlot();
      })
      .catch(() => undefined)
      .finally(() => {
        loading = undefined;
      });
    return loading;
  };

  ctx.slots.inject("hall.section", () => {
    slotOpen = true;
    registerSlot();
    return () => {
      slotOpen = false;
      offSlot?.();
      offSlot = undefined;
    };
  });

  ctx.effect(() => scheduleIdle(() => void ensureLoaded()), "app-services.preload");
  ctx.on("link/state", (state) => {
    if (state === "up" && !loaded && typeof location !== "undefined" && location.pathname.includes("/services")) {
      void ensureLoaded();
    }
  });
}
