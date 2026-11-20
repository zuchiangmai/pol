// 连接新设备 on the device that holds the identity (link.ts giver). Two pages
// lead to the same question: /give with the viewfinder, for a phone whose own
// camera opens a browser that does not hold the identity; and /link, what a
// phone's own camera opens (the host sends the code's room here, the code's
// key after the #). Both ask before anything is handed over: which city and
// site the new device logs in at, then one button; then both devices show the
// same six digits. Both pages, and the rows that lead to them (设置 → 身份,
// the avatar's sheet), are called 连接新设备: one action, one name.

import type { MainProps, Source } from "@pol/ui";
import { type ReactNode, useCallback, useRef, useState } from "react";
import type { Giving } from "../model.ts";
import { type Chrome, cityName, IdentityPage, type Words } from "./page.tsx";

export interface GiveFace extends Chrome {
  readonly hooks: { readonly giving: Source<Giving>; readonly said: Source<string>; readonly ready: Source<boolean> };
  /** A code the viewfinder read: true once one is taken; false for what is not a code. */
  readonly take: (code: string) => boolean;
  /** 允许: the sealed key goes to the new device's room. */
  readonly allow: () => Promise<void>;
  /** 取消: nothing is handed over. */
  readonly cancel: () => void;
  /** The camera's viewfinder in `box`, reading codes; what it returns closes it. */
  readonly lens: (box: HTMLElement, onCode: (code: string) => void) => () => void;
  /** What the city is called on a home screen (the page's apple-mobile-web-app-title); undefined when it says nothing. */
  readonly appName: () => string | undefined;
}

export type GiveProps = MainProps<GiveFace, "pol-identity">;
type T = GiveProps["t"];

function Back({ label, onClick }: { label: string; onClick: () => void }): ReactNode {
  return (
    <div className="row">
      <button className="btn primary" type="button" onClick={onClick}>
        {label}
      </button>
    </div>
  );
}

/** The question before anything leaves, and what came of it: the same on /give and /link. */
function Answer({
  at,
  allow,
  cancel,
  go,
  words,
  t,
}: {
  at: Giving;
  allow: () => Promise<void>;
  cancel: () => void;
  go: (address: string) => void;
  words: Words;
  t: T;
}): ReactNode {
  const done = (): void => go("/");
  switch (at.step) {
    case "confirm":
      return (
        <>
          <h2>{at.name ? t("让新设备登录「{name}」？", { name: at.name }) : t("让新设备登录你的身份？")}</h2>
          <p className="muted">{t("登录后，那台设备能以你的身份操作。")}</p>
          <dl className="id-rows">
            {at.city ? (
              <>
                <dt>{t("城")}</dt>
                <dd>{at.city}</dd>
              </>
            ) : null}
            <dt>{t("网址")}</dt>
            <dd>{at.site}</dd>
          </dl>
          <div className="row">
            <button
              className="btn"
              type="button"
              disabled={at.sending}
              onClick={() => {
                cancel();
                done();
              }}
            >
              {words.kernel("取消")}
            </button>
            <button className="btn primary" type="button" disabled={at.sending} onClick={() => void allow()}>
              {t("允许")}
            </button>
          </div>
        </>
      );
    case "sent":
      return (
        <>
          <h2>{t("核对数字")}</h2>
          <p className="muted">{t("新设备上应显示相同的数字。")}</p>
          <p className="id-code">{at.number}</p>
          <Back label={t("完成")} onClick={done} />
        </>
      );
    case "used":
      return (
        <>
          <h2>{t("这个码已用过")}</h2>
          <p className="muted">{t("请在新设备上重新生成。")}</p>
          <Back label={t("好")} onClick={done} />
        </>
      );
    case "failed":
      return (
        <>
          <h2>{t("没有交出")}</h2>
          <p className="muted">{at.why}</p>
          {at.answered ? <Back label={t("好")} onClick={done} /> : null}
        </>
      );
    default:
      return null;
  }
}

/** /give: the viewfinder, which closes once it read a code. */
function Viewfinder({
  take,
  lens,
  onInvalid,
  t,
}: {
  take: GiveFace["take"];
  lens: GiveFace["lens"];
  onInvalid: (wrong: boolean) => void;
  t: T;
}): ReactNode {
  const [taken, setTaken] = useState(false);
  const hit = useRef<(code: string) => void>(() => {});
  hit.current = (code) => {
    if (taken) return;
    const ok = take(code.trim());
    onInvalid(!ok);
    if (ok) setTaken(true);
  };
  // The viewfinder opens once its box is there, and closes with it, or once a code is taken.
  const cam = useCallback((node: HTMLDivElement | null) => (node ? lens(node, (code) => hit.current(code)) : undefined), [lens]);
  return (
    <>
      <p className="id-lead">{t("在新设备上选「用手机扫码登录」，再扫它出的码。")}</p>
      {taken ? <div className="id-cam" /> : <div className="id-cam" ref={cam} />}
    </>
  );
}

export function GivePage(props: GiveProps): ReactNode {
  const { useReady, usePanelInfo, renderFactorySlot, back, t } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  return (
    <IdentityPage title={t("连接新设备")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Give key={move} {...props} /> : null}
    </IdentityPage>
  );
}

function Give({ useGiving, useSaid, take, allow, cancel, lens, go, words, t }: GiveProps): ReactNode {
  const at = useGiving((g) => g);
  const said = useSaid((s) => s);
  const [invalid, setInvalid] = useState(false);
  return (
    <div>
      <div className="id-link">
        {at.step === "scan" ? (
          <Viewfinder take={take} lens={lens} onInvalid={setInvalid} t={t} />
        ) : (
          <Answer at={at} allow={allow} cancel={cancel} go={go} words={words} t={t} />
        )}
      </div>
      <p className="muted id-status" aria-live="polite">
        {invalid ? words.kernel("此码无效") : said}
      </p>
    </div>
  );
}

/** /link: the same question as the viewfinder's; without an identity here, where it is. */
export function LinkPage(props: GiveProps): ReactNode {
  const { useGiving, useCity, usePanelInfo, renderFactorySlot, back, allow, cancel, appName, go, words, t } = props;
  const at = useGiving((g) => g);
  const city = cityName(
    useCity((c) => c.name),
    words,
  );
  const app = appName() || city;
  return (
    <IdentityPage title={t("连接新设备")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="id-link">
        {at.step === "cut" ? (
          <>
            <h2>{t("这个链接不完整")}</h2>
            <p className="muted">{t("请在新设备上重新生成码，再扫一次。")}</p>
          </>
        ) : at.step === "none" ? (
          <>
            <h2>{t("这台设备还没有登录")}</h2>
            <p className="muted">{t("请用已登录 {city} 的手机扫描这个码。", { city })}</p>
            <div className="id-hint">
              <strong>{t("已把「{app}」添加到主屏幕？", { app })}</strong>
              <p className="muted">{t("身份存在那里。请从主屏幕打开「{app}」，点右上角的头像，再点「连接新设备」。", { app })}</p>
            </div>
          </>
        ) : (
          <Answer at={at} allow={allow} cancel={cancel} go={go} words={words} t={t} />
        )}
      </div>
    </IdentityPage>
  );
}
