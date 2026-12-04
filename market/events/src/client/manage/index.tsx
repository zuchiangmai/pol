import type { EventSpaceStatus } from "@pol/app-kit";
import { Button, ButtonLink } from "@pol/ui-kit/button";
import {
  ChartColumn,
  ExternalLink,
  LayoutDashboard,
  type LucideIcon,
  Megaphone,
  Radio,
  Settings as SettingsIcon,
  Users,
} from "lucide-react";
import { type ComponentType, type ReactNode, useState } from "react";
import { spaceStatusOf } from "../../select.ts";
import type { PageProps } from "../event.tsx";
import { evSlug, type T } from "../kit.ts";
import { phase, tally } from "../lib/ev.ts";
import { Count, kickerOf, rejected } from "../parts.tsx";
import { Guests } from "./guests.tsx";
import { Live } from "./live.tsx";
import { Overview } from "./overview.tsx";
import { PromoteSheet } from "./promote.tsx";
import { Settings } from "./settings.tsx";
import { StatusBadge } from "./ui.tsx";

const SPACE_TONE = { ok: "ok", wait: "wait", no: "bad" } as const;

function SpacePill({ t, space }: { readonly t: T; readonly space: EventSpaceStatus }): ReactNode {
  const label =
    space.standing === "ok"
      ? t("{space}：空间已确认", { space: space.spaceName })
      : space.standing === "no"
        ? t("{space}：空间未通过", { space: space.spaceName })
        : t("{space}：空间待审批", { space: space.spaceName });
  return (
    <span className={`ev-status ev-space-pill ${SPACE_TONE[space.standing]}`} data-standing={space.standing} title={space.why || undefined}>
      {label}
    </span>
  );
}

type TabDef = readonly [string, string, LucideIcon, ComponentType<PageProps & { readonly part?: string }>];

const TABS = (t: T, canRun: boolean, over: boolean): TabDef[] => [
  [
    "overview",
    over
      ? t("复盘", { $ctx: "Post-event manage page tab: this event's numbers and next steps" })
      : t("概览", { $ctx: "Manage page tab: this event's key tasks and numbers" }),
    over ? ChartColumn : LayoutDashboard,
    Overview,
  ],
  ...(canRun ? ([["live", t("活动中"), Radio, Live]] as const) : []),
  ["guests", t("名单", { $ctx: "Manage page tab: the people who signed up" }), Users, Guests],
  ["settings", t("设置"), SettingsIcon, Settings],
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
  const [on, , , Tab] = found ?? tabs[0] ?? ["overview", "", LayoutDashboard, Overview];
  const p = phase(e, now);
  const kicker = ["cancelled", "ended", "past"].includes(p) ? "" : kickerOf(t, p, m, e);
  const pending = tally(e).pending;
  const spacesOn = k.apps.some((x) => x.name === "spaces" && x.enabled);
  const space = spacesOn ? spaceStatusOf(k, e.id) : undefined;
  const slug = evSlug(k, e);
  const hrefOf = (key: string): string => {
    const seg = key === defaultTab ? "" : `/${key}`;
    const tail = key === "guests" && pending ? "/pending" : "";
    return `/events/${slug}/manage${seg}${tail}`;
  };
  return (
    <div className="ev-manage">
      <div className="ev-manage-h">
        <div className="ev-manage-top">
          <StatusBadge t={t} e={e} m={m} />
          {space ? <SpacePill t={t} space={space} /> : null}
          {kicker ? <span className="ev-kicker">{kicker}</span> : null}
        </div>
        <div className="ev-manage-title">
          <h2 className="ev-title">{e.title || t("未命名")}</h2>
          <div className="ev-mbar">
            {canRun ? (
              <Button className="ev-promote-open" onClick={() => setPromoting(true)}>
                <Megaphone aria-hidden />
                {t("宣发与分享")}
              </Button>
            ) : null}
            <ButtonLink href={`/events/${slug}`} variant="secondary">
              <ExternalLink aria-hidden />
              {t("公开页")}
            </ButtonLink>
          </div>
        </div>
      </div>
      <div className="ev-tabs" role="tablist">
        {tabs.map(([key, name, Icon]) => (
          <a key={key} role="tab" aria-selected={key === on} className={key === on ? "on" : ""} href={hrefOf(key)} data-replace="">
            <Icon className="ev-tab-i" aria-hidden />
            {name}
            {key === "live" && m === "day" ? <i className="ev-live-dot" aria-hidden /> : null}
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
