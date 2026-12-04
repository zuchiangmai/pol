import { withSaid } from "@pol/ui/helpers";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import { type ServicesFace, ServicesNav, type ServicesProps } from "./nav.tsx";
import type { ServicesSection } from "./section.tsx";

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
  const actions = withSaid(
    {
      choose: model.choose,
      setKey: model.setKey,
      deleteKey: model.deleteKey,
      importEnv: model.importEnv,
      ...(model.configurePersonalAi ? { configurePersonalAi: model.configurePersonalAi } : {}),
      ...(model.clearPersonalAi ? { clearPersonalAi: model.clearPersonalAi } : {}),
    },
    "pol-services",
  );
  const face = (): ServicesFace => ({
    hooks: model.sources,
    choose: actions.choose,
    setKey: actions.setKey,
    deleteKey: actions.deleteKey,
    importEnv: actions.importEnv,
    ...(actions.configurePersonalAi ? { configurePersonalAi: actions.configurePersonalAi } : {}),
    ...(actions.clearPersonalAi ? { clearPersonalAi: actions.clearPersonalAi } : {}),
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
