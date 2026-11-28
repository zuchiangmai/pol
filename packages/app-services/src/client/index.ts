// 「服务」's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry and its
// object layer's service, the model the plugin provides (model.services).

import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { type ServicesFace, ServicesSection } from "./section.tsx";

export const inject = ["slots", "model.services"];

export function apply(ctx: Context): void {
  const model = ctx["model.services"];
  const actions = withSaid(
    {
      choose: model.choose,
      setKey: model.setKey,
      deleteKey: model.deleteKey,
      importEnv: model.importEnv,
    },
    "pol-services",
  );
  const face = (): ServicesFace => ({
    hooks: model.sources,
    choose: actions.choose,
    setKey: actions.setKey,
    deleteKey: actions.deleteKey,
    importEnv: actions.importEnv,
  });
  // 身份 is first in the place (0), 服务 after it, where V0.2's 连接 stood.
  ctx.slots.inject("hall.section", () =>
    ctx.slots.register({ name: "hall.section", id: "services", order: 10, locale: "pol-services", inject: face }, ServicesSection),
  );
}
