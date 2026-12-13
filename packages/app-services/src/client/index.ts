import { bindUnwrappedCommands } from "@pol/ui/helpers";
import { scheduleIdle } from "@pol/ui-kit/host";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import { type ServicesFace, ServicesNav, type ServicesProps } from "./nav.tsx";
import type { ServicesSection } from "./section.tsx";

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

export const inject = ["slots", "locale", "model.services"];

export function apply(ctx: Context): void {
  const model = ctx["model.services"];
  const tServices = ctx.locale.bind("pol-services");
  const label = () => tServices("Services");
  const cmds = bindUnwrappedCommands(model.commands, "pol-services");
  const face = (): ServicesFace => ({
    hooks: model.sources,
    aiUsage: async (input) => {
      const { usage } = await cmds.aiUsage(input);
      if (!usage) throw new Error("This city doesn’t offer AI usage.");
      return usage;
    },
    choose: async (service, source) => {
      await cmds.choose(source === undefined ? { service } : { service, source });
    },
    setKey: async (name, value) => {
      await cmds.setKey({ name, value });
    },
    deleteKey: async (name) => {
      await cmds.deleteKey({ name });
    },
    importEnv: async (text) => (await cmds.importEnv({ text })).imported,
    configurePersonalAi: async (input) => {
      await cmds.configurePersonalAi(input);
    },
    clearPersonalAi: async () => {
      await cmds.clearPersonalAi();
    },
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
      ? ctx.slots.register({ name: "hall.section", id: "services", order: 10, label, locale: "pol-services", inject: face }, loaded)
      : ctx.slots.register(
          { name: "hall.section", id: "services", order: 10, label, locale: "pol-services", inject: () => ({ ...face(), onNeed }) },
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
