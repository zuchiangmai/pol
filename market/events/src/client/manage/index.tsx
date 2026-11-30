import { ExternalLink, Megaphone } from "lucide-react";
import { type ComponentType, type ReactNode, useState } from "react";
import type { PageProps } from "../event.tsx";
import type { T } from "../kit.ts";
import { phase, tally } from "../lib/ev.ts";
import { Count, kickerOf, rejected } from "../parts.tsx";
import { Guests } from "./guests.tsx";
import { Live } from "./live.tsx";
import { Overview } from "./overview.tsx";
import { PromoteSheet } from "./promote.tsx";
import { Settings } from "./settings.tsx";
import { LinkButton, StatusBadge } from "./ui.tsx";

type TabDef = readonly [string, string, ComponentType<PageProps & { readonly part?: string }>];

const TABS = (t: T, canRun: boolean, over: boolean): TabDef[] => [
  [
    "overview",
    over ? t("复盘", { $ctx: "会后管理页的标签：这一场的数字和下一步" }) : t("概览", { $ctx: "管理页的标签：这一场的要紧事和数字" }),
    Overview,
  ],
  ...(canRun ? ([["live", t("活动中"), Live]] as const) : []),
  ["guests", t("名单", { $ctx: "管理页的标签：报名的人" }), Guests],
  ["settings", t("设置"), Settings],
];

export function Manage({ part = "", tab, ...props }: PageProps & { readonly tab: string; readonly part?: string }): ReactNode {
  const { k, e, m, now } = props;
  const { t } = k;
  const canRun = !rejected(e) && m !== "cancelled";
  const defaultTab = canRun && m === "day" ? "live" : "overview";
  const tabs = TABS(t, canRun, m === "after");
  const [promoting, setPromoting] = useState(false);
  const normalized = tab === "registration" || tab === "more" ? "settings" : tab;
  const wanted = normalized === "" ? defaultTab : normalized;
  const found = tabs.find(([key]) => key === wanted);
  const [on, , Tab] = found ?? tabs[0] ?? ["overview", "", Overview];
  const p = phase(e, now);
  const kicker = ["cancelled", "ended", "past"].includes(p) ? "" : kickerOf(t, p, m, e);
  const pending = tally(e).pending;
  const hrefOf = (key: string): string => {
    const seg = key === defaultTab ? "" : `/${key}`;
    const tail = key === "guests" && pending ? "/pending" : "";
    return `/events/${e.id}/manage${seg}${tail}`;
  };
  return (
    <div className="ev-manage">
      <div className="ev-manage-h">
        <div className="ev-manage-top">
          <StatusBadge t={t} e={e} m={m} />
          {kicker ? <span className="ev-kicker">{kicker}</span> : null}
        </div>
        <div className="ev-manage-title">
          <h1 className="ev-title">{e.title || t("未命名")}</h1>
          <div className="ev-mbar">
            {canRun ? (
              <button type="button" data-variant="secondary" className="ui-button ev-promote-open" onClick={() => setPromoting(true)}>
                <Megaphone aria-hidden />
                {t("宣发与分享")}
              </button>
            ) : null}
            <LinkButton href={`/events/${e.id}`} variant="secondary">
              <ExternalLink aria-hidden />
              {t("公开页")}
            </LinkButton>
          </div>
        </div>
      </div>
      <div className="ev-tabs" role="tablist">
        {tabs.map(([key, name]) => (
          <a key={key} role="tab" aria-selected={key === on} className={key === on ? "on" : ""} href={hrefOf(key)}>
            {key === "live" && m === "day" ? <i className="ev-live-dot" aria-hidden /> : null}
            {name}
            {key === "guests" && pending ? (
              <>
                {" "}
                <Count n={pending} due />
              </>
            ) : null}
          </a>
        ))}
      </div>
      <div className="ev-tab" role="tabpanel">
        <Tab {...props} part={part} />
      </div>
      {promoting ? <PromoteSheet k={k} e={e} close={() => setPromoting(false)} /> : null}
    </div>
  );
}
