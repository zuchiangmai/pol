/* 管理页（/events/<一场>/manage/<标签>，spec #350 的 B3–B6，只给主办）：顶上标题和四个标签，下面是选中的那一个。
   四个标签各阶段都一样，一个标签一个文件，各自只拿 PageProps（这一场、我、此刻、动作）：
   概览 overview.tsx（#374）、名单 guests.tsx（#371）、报名 registration.tsx（#370）、更多 more.tsx（#373）。
   顶上一个状态标记（ui.tsx 的 StatusBadge：待审核、已驳回、已撤回、已发布、已取消、已结束），当天写几点开始、进行中。
   名单标签上有人待审批时带一个红的数（等着主办办的，parts.tsx 的 Count），点它直接到名单的待审批（/manage/guests/pending）。
   名单的筛选也写在地址里（/manage/guests/<筛选>，guests.tsx 的 FILTERS），交给标签的 part。
   这个文件只管标签和地址，往标签里加东西不用动它 */
import { ExternalLink } from "lucide-react";
import type { ComponentType } from "react";
import { domain } from "../../../v02/lib/i18n.js";
import { phase, tally } from "../lib/ev.js";
import { Count, kickerOf } from "../parts.tsx";
import type { PageProps } from "../types.ts";
import { Guests } from "./guests.tsx";
import { More } from "./more.tsx";
import { Overview } from "./overview.tsx";
import { Registration } from "./registration.tsx";
import { LinkButton, StatusBadge } from "./ui.tsx";

const t = domain("events");

/* 地址里的那一段、标签上的字、画哪一个；第一个是默认（/manage 后面不写） */
const TABS = (): [string, string, ComponentType<PageProps & { part?: string }>][] => [
  ["", t("概览", { $ctx: "管理页的标签：这一场的要紧事和数字" }), Overview],
  ["guests", t("名单", { $ctx: "管理页的标签：报名的人" }), Guests],
  ["registration", t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" }), Registration],
  ["more", t("更多"), More],
];

export function Manage({ part, ...props }: PageProps & { tab: string; part?: string }) {
  const { e, m, now, tab } = props;
  const tabs = TABS(),
    [, , Tab] = tabs.find(([k]) => k === tab) || tabs[0];
  const on = tabs.some(([k]) => k === tab) ? tab : "";
  /* 已取消、已结束由状态标记写，这里只写当天的（几点开始、进行中） */
  const p = phase(e, now),
    kicker = ["cancelled", "ended", "past"].includes(p) ? "" : kickerOf(p, m, e);
  const pending = tally(e).pending;
  return (
    <div className="ev-manage">
      <div className="ev-manage-h">
        <div className="ev-manage-top">
          <StatusBadge e={e} m={m} />
          {kicker ? <span className="ev-kicker">{kicker}</span> : null}
        </div>
        <div className="ev-manage-title">
          <h1 className="ev-title">{e.title || t("未命名")}</h1>
          <LinkButton href={"/events/" + e.id} variant="secondary">
            <ExternalLink aria-hidden />
            {t("公开页")}
          </LinkButton>
        </div>
      </div>
      <div className="ev-tabs" role="tablist">
        {tabs.map(([k, name]) => (
          <a
            key={k}
            role="tab"
            aria-selected={k === on}
            className={k === on ? "on" : ""}
            href={"/events/" + e.id + "/manage" + (k ? "/" + k : "") + (k === "guests" && pending ? "/pending" : "")}
          >
            {name}
            {k === "guests" && pending ? (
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
