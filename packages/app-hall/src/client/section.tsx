import type { Context } from "cordis";
import type { ComponentType, ReactNode } from "react";
import type { HallProps, Themes } from "./kit.ts";
import { Glyph } from "./page.tsx";

interface Section {
  readonly id: string;
  readonly order: number;
  readonly label: () => string;
  readonly color: string;
  readonly icon: ReactNode;
  readonly Pane: ComponentType<HallProps & { readonly inner: string }>;
  readonly Peek?: ComponentType<HallProps>;
  readonly visible?: (themes: Themes) => boolean;
}

export function SectionEntry({ definition, ...props }: HallProps & { readonly definition: Section }): ReactNode {
  const { id, color, icon, label, Pane, Peek } = definition;
  const { section, place, home, sub } = props;
  if (place === "pane") return section === id ? <Pane {...props} inner={sub ?? ""} /> : null;
  return (
    <a className={`hl-item${section === id ? " on" : ""}`} href={`${home}/${id}`} {...(sub !== undefined ? { "data-replace": "" } : {})}>
      <Glyph c={color}>{icon}</Glyph>
      <span className="grow">{label()}</span>
      <span className="hl-peek">{Peek ? <Peek {...props} /> : null}</span>
      <i className="hl-go">›</i>
    </a>
  );
}

export function section(definition: Section) {
  const { id, order, label, visible } = definition;
  return {
    name: `hall-${id}`,
    inject: ["slots", "hallClient"],
    definition,
    apply(ctx: Context) {
      const face = ctx.hallClient;
      ctx.slots.inject("hall.section", () => {
        const add = () =>
          ctx.slots.register(
            { name: "hall.section", id, order, label, locale: "hall", inject: () => ({ ...face, definition }) },
            SectionEntry,
          );
        if (!visible) return add();
        const { themes } = face.hooks;
        let off: (() => void) | undefined;
        const sync = () => {
          if (visible(themes.getSnapshot())) off ??= add();
          else if (off) {
            off();
            off = undefined;
          }
        };
        sync();
        const stop = themes.subscribe(sync);
        return () => {
          stop();
          off?.();
        };
      });
    },
  };
}
