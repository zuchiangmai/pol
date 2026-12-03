import { withSaid } from "@pol/ui/helpers";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import { type ServicesFace, ServicesNav, type ServicesProps } from "./nav.tsx";

const LazyServicesPane = lazy(async () => ({ default: (await import("./section.tsx")).ServicesSection }));

function ServicesEntry(props: ServicesProps): ReactNode {
  if (props.place === "nav") return createElement(ServicesNav, props);
  if (props.place !== "pane" || props.section !== "services") return null;
  const fallback = createElement(PageSkeleton, { label: props.t("服务") });
  return createElement(Suspense, { fallback }, createElement(LazyServicesPane, props));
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
  ctx.slots.inject("hall.section", () =>
    ctx.slots.register({ name: "hall.section", id: "services", order: 10, locale: "pol-services", inject: face }, ServicesEntry),
  );
}
