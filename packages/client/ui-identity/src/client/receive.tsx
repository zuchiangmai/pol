// 登录 (/receive), as Signal's welcome asks it (我可以用旧手机 / 我无法用旧手机):
// with a device that holds the identity, which stops no device, or with the
// recovery key, which stops the others. Both are on the page at once, with
// the old version's recovery key as a third way while the upgrade's page is
// on this device; 新建身份 at the foot.
//
// 用手机扫码登录 (/receive/scan): this device's code at once with the time it
// has left, Signal's three steps under it (QuickRestoreQRScreen); then the
// number both devices show and the identity this one becomes (link.ts). The
// key is taken only on 一致.

import type { MainProps, Source } from "@pol/ui";
import { Qr } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useState } from "react";
import type { Receiving } from "../model.ts";
import { type Chrome, cityName, IdentityPage, type Net, type NetHooks, needsCity, type Words } from "./page.tsx";

// ---- 登录

export interface ReceiveFace extends Chrome, Net {
  /** Whether the upgrade's page is on this device (its row shows it), for the old version's recovery key. */
  readonly hooks: { readonly upgradable: Source<boolean> } & NetHooks;
}

export type ReceiveProps = MainProps<ReceiveFace, "pol-identity">;

function Choice({ title, line, down = false, onClick }: { title: string; line: string; down?: boolean; onClick: () => void }): ReactNode {
  return (
    <button className="id-choice" type="button" disabled={down} onClick={onClick}>
      <b>{title}</b>
      <span>{line}</span>
    </button>
  );
}

export function ReceivePage(props: ReceiveProps): ReactNode {
  const { useUpgradable, useLink, useRegistration, need, usePanelInfo, renderFactorySlot, back, go, words, t } = props;
  const upgradable = useUpgradable((on) => on);
  // The first way needs the city's answer: off while the city cannot be reached, and it says so.
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  return (
    <IdentityPage title={words.kernel("登录")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="id-choices">
        <Choice
          title={needsCity(t("我可以用已登录的设备"), down, words)}
          line={t("用已登录的设备扫描二维码，快速登录")}
          down={down}
          onClick={() => (unregistered ? need() : go("/receive/scan"))}
        />
        <Choice title={t("我无法用已登录的设备")} line={words.kernel("使用恢复密钥登录")} onClick={() => go("/recover")} />
        {upgradable ? <Choice title={t("我有旧版的恢复密钥")} line={t("从旧版迁移身份")} onClick={() => go("/upgrade/key")} /> : null}
      </div>
      <p className="id-foot center">
        {t("还没有身份？")}
        <button className="link" type="button" onClick={() => go("/new")}>
          {words.kernel("新建身份")}
        </button>
      </p>
    </IdentityPage>
  );
}

// ---- 用手机扫码登录

/** How long a code lasts (link.ts CODE_MS), for the bar under it. */
const CODE_MS = 5 * 60_000;

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export interface ScanFace extends Chrome {
  readonly hooks: { readonly receiving: Source<Receiving>; readonly said: Source<string> };
  /** A new code. */
  readonly again: () => void;
  /** 一致: takes the key; true once taken. */
  readonly yes: () => Promise<boolean>;
  /** 不一致. */
  readonly no: () => void;
  readonly copy: (text: string) => Promise<boolean>;
  /** The time now, for the time a code has left. */
  readonly now: () => number;
}

export type ScanProps = MainProps<ScanFace, "pol-identity">;
type T = ScanProps["t"];

function Again({ again, words }: { again: () => void; words: Words }): ReactNode {
  return (
    <div className="row">
      <button className="btn primary" type="button" onClick={again}>
        {words.kernel("重新生成")}
      </button>
    </div>
  );
}

interface CodeProps {
  readonly url: string;
  readonly until: number;
  readonly now: () => number;
  readonly copy: ScanFace["copy"];
  readonly city: string;
  readonly words: Words;
  readonly t: T;
}

/** The code, its three steps, and the time it has left, said each second. */
function Code({ url, until, now, copy, city, words, t }: CodeProps): ReactNode {
  const [, tick] = useState(0);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const ms = until - now();
  const share = Math.max(0, Math.min(100, (ms / CODE_MS) * 100));
  const take = async (): Promise<void> => setCopied((await copy(url)) ? words.kernel("已复制") : words.health("复制失败，请手动复制"));
  return (
    <>
      <h2>{t("用手机扫码登录")}</h2>
      <div className="id-qr">
        <Qr value={url} />
      </div>
      {/* Three steps, as Signal's QuickRestoreQRScreen says them. */}
      <ol className="id-steps">
        <li>{city ? t("在已登录的设备上打开「{city}」", { city }) : t("在已登录的设备上打开本城")}</li>
        <li>{t("点头像，再点「连接新设备」；或者用手机相机")}</li>
        <li>{t("扫描此二维码")}</li>
      </ol>
      <p className="id-left">
        <span className="id-bar">
          <i style={{ width: `${share}%` }} />
        </span>
        <span>{t("{time} 后失效", { time: clock(ms) })}</span>
      </p>
      <div className="row">
        <button className="btn" type="button" onClick={() => void take()}>
          {t("复制链接")}
        </button>
      </div>
      <p className="muted">{copied}</p>
    </>
  );
}

function Step({ at, props }: { at: Receiving; props: ScanProps }): ReactNode {
  const { again, yes, no, copy, now, go, useCity, words, t } = props;
  const city = cityName(
    useCity((c) => c.name),
    words,
  );
  switch (at.step) {
    case "starting":
      return null;
    case "code":
      return <Code url={at.url} until={at.until} now={now} copy={copy} city={city} words={words} t={t} />;
    case "expired":
      return (
        <>
          <h2>{t("码已过期")}</h2>
          <Again again={again} words={words} />
        </>
      );
    case "unreadable":
      return (
        <>
          <h2>{t("无法登录")}</h2>
          <p className="muted">{t("收到的信息无法验证。请重新扫码。")}</p>
          <Again again={again} words={words} />
        </>
      );
    case "cancelled":
      return (
        <>
          <h2>{t("为安全起见，已取消登录")}</h2>
          <p className="muted">{t("数字不一致。请重新生成码再试。")}</p>
          <Again again={again} words={words} />
        </>
      );
    case "compare":
      return (
        <>
          <h2>{t("登录这台设备")}</h2>
          <p className="muted">{t("已登录的设备上显示的也是这串数字吗？")}</p>
          <p className="id-code">{at.number}</p>
          <p className="muted">{t("以这个身份登录：")}</p>
          <p className="mono">{at.did}</p>
          {at.replaces ? <p className="id-warn">{t("这台设备上现在的身份会被替换。")}</p> : null}
          <div className="row">
            <button className="btn" type="button" disabled={at.taking} onClick={no}>
              {words.kernel("不一致")}
            </button>
            <button
              className="btn primary"
              type="button"
              disabled={at.taking}
              onClick={() => {
                void yes().then((taken) => taken && go("/"));
              }}
            >
              {t("一致，登录")}
            </button>
          </div>
        </>
      );
  }
}

export function ScanPage(props: ScanProps): ReactNode {
  const { useReceiving, useSaid, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const at = useReceiving((r) => r);
  const said = useSaid((s) => s);
  return (
    <IdentityPage title={words.kernel("登录")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div>
        <div className="id-link">
          <Step at={at} props={props} />
        </div>
        <p className="muted id-status" aria-live="polite">
          {said}
        </p>
      </div>
      <p className="muted">{at.step === "compare" && at.refused ? t("无法登录：收到的信息无法验证。") : ""}</p>
    </IdentityPage>
  );
}
