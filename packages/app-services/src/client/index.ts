// 「服务」's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry and its
// object layer's service, the model the plugin provides (model.services). It
// puts 设置's 服务 section into the place 设置 leaves, hall.section, once 设置
// has declared it; when 「服务」 unloads, the model goes, this plugin stops,
// and the section with it. The place's name and the props 设置 gives in it
// are 设置's, the same for a section written the old way or this way.

import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import { type ServicesFace, type ServicesProps, ServicesSection } from "./section.tsx";

export const inject = ["slots", "model.services"];

/**
 * dsh's registry as this plugin meets hall.section. 设置 declares the place when it registers (its `children`), and
 * the place's type is 设置's to merge into dsh's SlotMap; dsh's SlotMap can be merged into only from @pol/ui today
 * (no other package resolves dsh's packages), and 设置 has not been rewritten yet (P3). Until it is, the place is
 * named here, with the one registration this plugin makes in it.
 */
interface HallSection {
  inject(slot: "hall.section", callback: () => () => void): () => void;
  register(
    options: {
      readonly name: "hall.section";
      readonly id: string;
      readonly order: number;
      readonly locale: string;
      readonly inject: () => ServicesFace;
    },
    component: (props: ServicesProps) => ReactNode,
  ): () => void;
}

export function apply(ctx: Context): void {
  const model = ctx["model.services"];
  // What an action throws is in source words; it reaches the section in the person's.
  const actions = withSaid({ choose: model.choose, setKey: model.setKey, importEnv: model.importEnv }, "pol-services");
  const face = (): ServicesFace => ({ hooks: model.sources, choose: actions.choose, setKey: actions.setKey, importEnv: actions.importEnv });
  const slots = ctx.slots as unknown as HallSection;
  // 身份 is first in the place (0), 服务 after it, where V0.2's 连接 stood.
  slots.inject("hall.section", () =>
    slots.register({ name: "hall.section", id: "services", order: 10, locale: "pol-services", inject: face }, ServicesSection),
  );
}
