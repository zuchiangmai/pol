import { hookOf } from "@pol/ui/testing";
import type { ReactNode } from "react";
import { plugin as apps } from "../src/client/apps.tsx";
import { plugin as cities } from "../src/client/cities.tsx";
import { plugin as data } from "../src/client/data.tsx";
import { DeveloperMode, plugin as developer } from "../src/client/developer.tsx";
import type { ControlProps, ShellProps } from "../src/client/kit.ts";
import { plugin as language } from "../src/client/lang.tsx";
import { HallPage } from "../src/client/page.tsx";
import { SectionEntry } from "../src/client/section.tsx";
import { plugin as theme } from "../src/client/themes.tsx";
import type { HallSectionOwner } from "../src/model.ts";

const sections = [cities, language, theme, data, apps];
export const builtins = [...sections, developer];

type Props = ControlProps & {
  readonly sub: string;
  readonly companion?: (owner: HallSectionOwner) => ReactNode;
};

function isSection(owner: object): owner is HallSectionOwner {
  return (
    "section" in owner &&
    typeof owner.section === "string" &&
    "home" in owner &&
    typeof owner.home === "string" &&
    "place" in owner &&
    (owner.place === "nav" || owner.place === "pane") &&
    (!("sub" in owner) || typeof owner.sub === "string")
  );
}

export function HallFrame({ sub, companion, ...props }: Props): ReactNode {
  const themes = props.useThemes((state) => state);
  const visible = sections.map((p) => p.definition).filter((p) => !p.visible || p.visible(themes));
  const titles = new Map(visible.map((p) => [p.id, p.label()]));
  titles.set("services", props.words["pol-services"]("Services"));
  const renderSlot: ShellProps["renderSlot"] = (name, owner) => {
    if (name === "hall.controls") return <DeveloperMode {...props} />;
    if (!isSection(owner)) throw new Error("Missing section owner");
    const extra = companion?.(owner);
    if (owner.place === "pane") {
      const definition = visible.find((p) => p.id === owner.section);
      return definition ? <SectionEntry definition={definition} {...props} {...owner} /> : extra;
    }
    const draw = (definition: typeof cities.definition) => (
      <SectionEntry key={definition.id} definition={definition} {...props} {...owner} />
    );
    return (
      <>
        {visible.filter((p) => p.order < 10).map(draw)}
        {extra}
        {visible.filter((p) => p.order >= 10).map(draw)}
      </>
    );
  };
  return <HallPage {...props} sub={sub} useSections={hookOf(titles)} renderSlot={renderSlot} />;
}
