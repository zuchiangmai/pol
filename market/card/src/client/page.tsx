import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import type { ReactNode } from "react";
import type { CardPageProps } from "./face.ts";
import { PersonCardBody, PersonCardEditSheet } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./card.css";

/** Standalone `/card` page for viewing and editing one's own Namecard from onboarding or Workshop. */
export function CardPage({
  useCards,
  useNames,
  useApps,
  useFile,
  useStore,
  actions,
  saveCard,
  copyText,
  readAvatar,
  renderFactorySlot,
  toast,
  go,
  t,
}: CardPageProps): ReactNode {
  const snap = useCards((s) => s);
  const names = useNames((n) => n);
  const editing = useStore((s) => s.editing);
  const title = useApps((apps) => apps.find((a) => a.name === "card")?.title ?? t("名片"));

  const fallbackBar = (
    <PageBar
      title={title}
      named={false}
      picture={<Picture art="symbolon" title={title} />}
      back={{ label: t("返回桌面"), go: () => go("/") }}
    />
  );
  const bar = renderFactorySlot("city.bar", { title, named: false, picture: { art: "symbolon" } }, { fallback: fallbackBar });
  const line = renderFactorySlot("city.line", {});

  return (
    <div className="frame cd-frame">
      {bar}
      {line}
      <div className="cd-page">
        <header className="cd-page-head">
          <h1>{title}</h1>
          <p className="cd-page-lead">
            {t("你在本城的公开名片。别人点击活动发起人、嘉宾等位置的名字时，无需跳转即可看到你的简介与联系方式。")}
          </p>
        </header>

        {snap.me === "" ? (
          <div className="cd-surface cd-signin-box">
            <p className="cd-empty">{t("登录后即可设置你在本城的昵称、简介与联系方式。")}</p>
            <button type="button" className="btn primary" onClick={() => go("/receive")}>
              {t("去登录")}
            </button>
          </div>
        ) : (
          <div className="cd-surface">
            <PersonCardBody
              did={snap.me}
              snap={snap}
              names={names}
              useFile={useFile}
              copyText={copyText}
              toast={toast}
              go={go}
              onEdit={!snap.closed ? () => actions.setEditing(true) : undefined}
              t={t}
            />
          </div>
        )}

        <PersonCardEditSheet
          open={editing}
          onOpenChange={(next) => actions.setEditing(next)}
          snap={snap}
          names={names}
          useFile={useFile}
          saveCard={saveCard}
          readAvatar={readAvatar}
          toast={toast}
          t={t}
        />
      </div>
    </div>
  );
}
