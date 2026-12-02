import {
  type ContactAnswer,
  defaultEventFeedbackDef,
  defaultHostApplyDef,
  type FoldedFormEntry,
  isAccountHost,
  isStandIn,
} from "@pol/app-kit";
import { shortName } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { FormRenderer } from "@pol/ui-kit/form-renderer";
import type { ReactNode } from "react";
import type { PageProps } from "./event.tsx";
import { evSlug, type Kit, type T } from "./kit.ts";
import { faceName, facesOf, type Run } from "./parts.tsx";

const REVIEW_LABEL = (t: T, status: FoldedFormEntry["status"]): { text: string; tone: string } => {
  if (status === "ok") return { text: t("已通过"), tone: "ok" };
  if (status === "no") return { text: t("已驳回"), tone: "bad" };
  return { text: t("待审核"), tone: "wait" };
};

const formatContact = (val: unknown): string => {
  if (typeof val !== "object" || val === null) return "";
  const c = val as Partial<ContactAnswer>;
  if (!c.value) return "";
  return c.channel ? `${c.channel} · ${c.value}` : c.value;
};

/** Standalone feedback route (`/events/<id>/feedback`) accessible to both members and visitors (#4). */
export function FeedbackPage({ k, e, m }: PageProps): ReactNode {
  const { t } = k;
  const baseDef = defaultEventFeedbackDef(e.id, e.title || t("未命名"));
  const storedDef = k.forms.defs.get(baseDef.id);
  const resolvedDef = storedDef ? { ...storedDef, title: e.title || storedDef.title } : baseDef;
  const effectiveDef = k.closed !== undefined || e.archived ? { ...resolvedDef, open: false } : resolvedDef;
  const existing = k.me ? k.forms.entries.find((x) => x.scope === "event-feedback" && x.target === e.id && x.by === k.me) : undefined;

  const hostNames = e.src
    ? facesOf(e).map((f) => ({ name: faceName(k, f) }))
    : (e.hosts.length ? e.hosts : [e.host]).map((h) => ({
        name: isAccountHost(h) && !isStandIn(h) ? k.nameOf(h) : shortName(h),
      }));

  const closedNotice =
    k.closed !== undefined
      ? t("这座城已关闭，不能再提交活动反馈。")
      : e.archived
        ? t("这场活动来自旧版记录，暂不支持提交反馈。")
        : undefined;

  return (
    <section className="ev-form-page">
      <div className="ev-form-card">
        <header className="ev-form-head">
          <p className="ev-form-kicker">{t("活动后反馈")}</p>
          <h2 className="ev-form-title">{e.title || t("未命名")}</h2>
          <div className="ev-form-meta">
            <span>{t("发起人")}</span>
            <span className="ev-form-hosts">{hostNames.map((h) => h.name).join(" · ")}</span>
            {e.place ? <span> · {e.place}</span> : null}
          </div>
          {existing ? (
            <div className="ev-form-status">
              <span className="ev-tag ok">{t("已提交反馈")}</span>
              {existing.pending ? <span className="unsent">{t("未发送")}</span> : null}
            </div>
          ) : null}
        </header>

        <FormRenderer
          def={effectiveDef}
          initial={existing?.answers}
          hideHeader
          t={t}
          closedText={closedNotice}
          submitLabel={existing ? t("更新反馈") : t("提交反馈")}
          onSubmit={async (answers) => {
            await k.a.submitForm({ def: resolvedDef, answers });
            k.toast(existing ? t("已更新你的反馈") : t("已收到你的反馈"));
          }}
        />
      </div>

      <p className="ev-form-back">
        <a className="link" href={`/events/${evSlug(k, e)}`}>
          {m === "after" ? t("查看活动回顾") : t("返回活动详情")}
        </a>
      </p>
    </section>
  );
}

/** Public city-level host application and background vetting route (`/events/host-apply`) (#5). */
export function HostApplyPage({ k }: { readonly k: Kit; readonly run: Run }): ReactNode {
  const { t } = k;
  const cityId = k.city?.id ?? "";
  const baseDef = defaultHostApplyDef(cityId);
  const resolvedDef = (cityId ? k.forms.defs.get(baseDef.id) : undefined) ?? baseDef;
  const effectiveDef = k.closed !== undefined ? { ...resolvedDef, open: false } : resolvedDef;
  const mine = k.me ? k.forms.entries.filter((x) => x.scope === "host-apply" && x.by === k.me) : [];

  return (
    <section className="ev-form-page">
      <div className="ev-form-card">
        <header className="ev-form-head">
          <p className="ev-form-kicker">{k.city?.name ?? t("社区活动")}</p>
          <h2 className="ev-form-title">{t("申请发起活动")}</h2>
          <p className="ev-form-desc">{t("留下联系方式与活动设想，策展人审核后会与你联系。")}</p>
        </header>

        <FormRenderer
          def={effectiveDef}
          hideHeader
          t={t}
          closedText={k.closed !== undefined ? t("这座城已关闭，不再接受新申请。") : undefined}
          submitLabel={t("提交申请")}
          onSubmit={async (answers) => {
            await k.a.submitForm({ def: resolvedDef, answers });
            k.toast(t("申请已提交，策展团队将尽快联系你"));
          }}
        />
      </div>

      {mine.length > 0 ? (
        <section className="ev-form-card">
          <h2 className="ev-form-sub">{t("我的申请")}</h2>
          <ul className="ev-form-list">
            {mine.map((item) => {
              const badge = REVIEW_LABEL(t, item.status);
              const contactText = formatContact(item.answers.contact);
              const topic = typeof item.answers.topic === "string" ? item.answers.topic : "";
              const name = typeof item.answers.name === "string" ? item.answers.name : "";
              return (
                <li key={item.id} className="ev-form-entry">
                  <div className="ev-form-entry-top">
                    <b>{topic || name || t("申请发起活动")}</b>
                    <div className="ev-form-status">
                      <span className={`ev-tag ${badge.tone}`}>{badge.text}</span>
                      {item.pending ? <span className="unsent">{t("未发送")}</span> : null}
                    </div>
                  </div>
                  <p className="ev-form-entry-meta">{[name, contactText, fmt.dateTime(item.at)].filter(Boolean).join(" · ")}</p>
                  {item.note ? (
                    <p className="ev-form-entry-note">
                      <span>{t("备注")}</span>
                      <span dir="auto">{item.note}</span>
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
