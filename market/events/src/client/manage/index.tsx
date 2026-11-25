/* 管理页（/events/<一场>/manage/<标签>，只给主办）：顶上标题和标签栏，下面是选中的那一个。
   「活动中」（live.tsx）独立成一个标签，与概览（overview.tsx）、名单（guests.tsx）、报名（registration.tsx）、更多（more.tsx）并列；
   已驳回或已取消的场次不设「活动中」。
   活动当天（m === "day"）打开 /events/<一场>/manage 默认落在「活动中」，点「概览」（/manage/overview）仍可随时看邀请、报名与主办；
   会前与会后默认落在「概览」，点「活动中」（/manage/live）也可随时查看签到与现场入口。 */
import { ExternalLink } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import type { PageProps } from "../event.tsx";
import type { T } from "../kit.ts";
import { phase, tally } from "../lib/ev.ts";
import { Count, kickerOf, rejected } from "../parts.tsx";
import { Guests } from "./guests.tsx";
import { Live } from "./live.tsx";
import { More } from "./more.tsx";
import { Overview } from "./overview.tsx";
import { Registration } from "./registration.tsx";
import { LinkButton, StatusBadge } from "./ui.tsx";

type TabDef = readonly [string, string, ComponentType<PageProps & { readonly part?: string }>];

const TABS = (t: T, canRun: boolean): TabDef[] => [
  ["overview", t("概览", { $ctx: "管理页的标签：这一场的要紧事和数字" }), Overview],
  ...(canRun ? ([["live", t("活动中"), Live]] as const) : []),
  ["guests", t("名单", { $ctx: "管理页的标签：报名的人" }), Guests],
  ["registration", t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" }), Registration],
  ["more", t("更多"), More],
];

export function Manage({ part = "", tab, ...props }: PageProps & { readonly tab: string; readonly part?: string }): ReactNode {
  const { k, e, m, now } = props;
  const { t } = k;
  const canRun = !rejected(e) && m !== "cancelled";
  const defaultTab = canRun && m === "day" ? "live" : "overview";
  const tabs = TABS(t, canRun);
  const wanted = tab === "" ? defaultTab : tab;
  const found = tabs.find(([key]) => key === wanted);
  const [on, , Tab] = found ?? tabs[0] ?? ["overview", "", Overview];
  /* 已取消、已结束由状态标记写，这里只写当天的（几点开始、进行中） */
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
          <LinkButton href={`/events/${e.id}`} variant="secondary">
            <ExternalLink aria-hidden />
            {t("公开页")}
          </LinkButton>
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
    </div>
  );
}
