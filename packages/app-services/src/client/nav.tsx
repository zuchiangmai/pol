import type { MainProps, Source } from "@pol/ui";
import type { CSSProperties, ReactNode } from "react";
import type { Services, ServicesModel } from "../model.ts";

/** What the section's registration hands it (index.ts): the table, and the actions. */
export interface ServicesFace {
  readonly hooks: { readonly services: Source<Services> };
  readonly choose: ServicesModel["choose"];
  readonly setKey: ServicesModel["setKey"];
  readonly deleteKey: ServicesModel["deleteKey"];
  readonly importEnv: ServicesModel["importEnv"];
  readonly configurePersonalAi?: ServicesModel["configurePersonalAi"];
  readonly clearPersonalAi?: ServicesModel["clearPersonalAi"];
}

/** What 设置 gives each section it draws in hall.section (packages/app-hall/src/client/page.tsx). */
export interface HallSectionOwner {
  readonly section: string;
  readonly place: string;
  readonly sub?: string;
  readonly home?: string;
}

/** What the section is given: the standard kit, its face's hooks and actions, `t`, and 设置's owner props. */
export type ServicesProps = Omit<MainProps<ServicesFace, "pol-services">, "sub"> & HallSectionOwner;

const CONTROL_PLANE_SERVICES = new Set(["switch", "config"]);

export function ServicesNav({ useServices, t, section, place, home = "/settings/hall" }: ServicesProps): ReactNode {
  const rawList = useServices((s) => s.rows);
  if (place !== "nav") return null;
  const list = rawList.filter((r) => !CONTROL_PLANE_SERVICES.has(r.name));
  const missing = list.filter((s) => s.active === undefined).length;
  const on = section === "services";
  return (
    <a className={`hl-item${on ? " on" : ""}`} href={`${home}/services`} aria-current={on ? "page" : undefined}>
      <i className="hl-ico" style={{ "--k": "#1F6F6B" } as CSSProperties}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5" />
        </svg>
      </i>
      <span className="grow">{t("Services")}</span>
      <span className="hl-peek">{missing ? t("{n} unavailable", { n: missing }) : list.length ? t("Everything’s working") : ""}</span>
      <i className="hl-go">›</i>
    </a>
  );
}
