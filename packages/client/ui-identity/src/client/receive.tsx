// 登录 (/receive), as Signal's welcome asks it: whether the person has an
// identity here at all, 新建身份 or 我已有身份 (owner 2026-11-22). Then
// 我已有身份 (/receive/ways): with a device that holds the identity, which
// stops no device, or with the recovery key, which stops the others.
//
// 用手机扫码登录 (/receive/scan): this device's code at once with the time it
// has left, Signal's three steps under it (QuickRestoreQRScreen); then the
// number both devices show beside the card of the identity this one becomes
// (link.ts), as the upgrade shows the old identity's; the key is taken only on
// 一致, and 欢迎回来 says what came.

import { shortName } from "@pol/contract/names";
import type { MainProps, Source } from "@pol/ui";
import { Qr } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useState } from "react";
import type { Receiving } from "../model.ts";
import { CityMark, DoneHead, enter, type Row, Rows, WhoCard } from "./journey.tsx";
import { type Chrome, cityName, IdentityPage, type Net, type NetHooks, needsCity, type Words } from "./page.tsx";

// ---- 登录

export interface ReceiveFace extends Chrome, Net {
  /** Whether the upgrade's page is on this device (its row shows it), for the old version's recovery key. */
  readonly hooks: { readonly upgradable: Source<boolean> } & NetHooks;
}

export type ReceiveProps = MainProps<ReceiveFace, "pol-identity">;

/**
 * 登录's first screen asks one thing, as Signal's welcome does: whether the person has an identity in this city. Two
 * buttons of one width, 新建身份 and 我已有身份 (which way they bring it is the next screen's question); the old
 * version's recovery key a line under them while the upgrade's page is on this device.
 */
export function ReceivePage(props: ReceiveProps): ReactNode {
  const { useUpgradable, useCity, usePanelInfo, renderFactorySlot, back, go, words, t } = props;
  const upgradable = useUpgradable((on) => on);
  const city = useCity((c) => c.did);
  const name = cityName(
    useCity((c) => c.name),
    words,
  );
  return (
    <IdentityPage title={words.kernel("登录")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="jr">
        <CityMark did={city} />
        <h2 {...enter(1, "center")}>{name}</h2>
        <p {...enter(2, "muted center")}>{t("你的身份只存在你自己的设备上，本城只替你转交和保存。")}</p>
        <div {...enter(3, "jr-acts")}>
          <button className="btn primary" type="button" onClick={() => go("/new")}>
            {words.kernel("新建身份")}
          </button>
          <button className="btn" type="button" onClick={() => go("/receive/ways")}>
            {t("我已有身份")}
          </button>
          {upgradable ? (
            <p className="jr-aside">
              {t("有旧版的恢复密钥？")}
              <button className="link" type="button" onClick={() => go("/upgrade/key")}>
                {t("升级旧版身份")}
              </button>
            </p>
          ) : null}
        </div>
      </div>
    </IdentityPage>
  );
}

const QR_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <rect x="4" y="4" width="6" height="6" rx="1" />
    <rect x="14" y="4" width="6" height="6" rx="1" />
    <rect x="4" y="14" width="6" height="6" rx="1" />
    <path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 20h2M20 14v2" />
  </svg>
);
const KEY_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l9-9M17 6l3 3M14.5 8.5l2 2" />
  </svg>
);

/**
 * 我已有身份: how the identity comes to this device. Two cards, the other device first and marked 最快 (the way
 * that stops no device); the recovery key, in the password manager or on the 恢复单, after it.
 */
export function WaysPage(props: ReceiveProps): ReactNode {
  const { useLink, useRegistration, need, usePanelInfo, renderFactorySlot, back, go, words, t } = props;
  // The first way needs the city's answer: off while the city cannot be reached, and it says so.
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  return (
    <IdentityPage title={t("我已有身份")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="jr">
        <h2 {...enter(0)}>{t("怎么把身份带到这台设备")}</h2>
        <p {...enter(1, "muted")}>{t("你的身份在别的设备上，或者在你存好的恢复密钥里。")}</p>
        <button {...enter(2, "jr-choice")} type="button" disabled={down} onClick={() => (unregistered ? need() : go("/receive/scan"))}>
          <i>{QR_ICON}</i>
          <span>
            <b>{needsCity(t("用另一台设备扫码"), down, words)}</b>
            <span>{t("已经登录本城的手机或电脑")}</span>
          </span>
          <em>{t("最快")}</em>
        </button>
        <button {...enter(3, "jr-choice")} type="button" onClick={() => go("/recover")}>
          <i>{KEY_ICON}</i>
          <span>
            <b>{t("用恢复密钥")}</b>
            <span>{t("密码管理器里的，或恢复单图片")}</span>
          </span>
        </button>
      </div>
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

function Step({ at, props, onTaken }: { at: Receiving; props: ScanProps; onTaken: (did: string) => void }): ReactNode {
  const { again, yes, no, copy, now, useCity, words, t } = props;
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
        <div className="jr">
          <h2 {...enter(0)}>{t("是你吗？")}</h2>
          <p {...enter(1, "muted")}>{t("已登录的设备上显示的也是这串数字吗？")}</p>
          <p {...enter(2, "id-code")}>{at.number}</p>
          <Card did={at.did} useName={props.useName} t={t} />
          {at.replaces ? <p className="id-warn">{t("这台设备上现在的身份会被替换。")}</p> : null}
          <div className="jr-acts">
            <button
              className="btn primary"
              type="button"
              disabled={at.taking}
              onClick={() => {
                void yes().then((taken) => taken && onTaken(at.did));
              }}
            >
              {t("一致，登录")}
            </button>
            <button className="btn" type="button" disabled={at.taking} onClick={no}>
              {words.kernel("不一致")}
            </button>
          </div>
        </div>
      );
  }
}

export function ScanPage(props: ScanProps): ReactNode {
  const { useReceiving, useSaid, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const at = useReceiving((r) => r);
  const said = useSaid((s) => s);
  /** The identity this device took on 一致: 欢迎回来 in the code's place. */
  const [taken, setTaken] = useState<string | undefined>(undefined);
  return (
    <IdentityPage title={words.kernel("登录")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {taken !== undefined ? (
        <Welcome
          {...props}
          did={taken}
          rows={[{ id: "identity", label: t("身份"), state: "done", text: t("已接收") }]}
          note={t("原来那台设备照常可以用。")}
        />
      ) : (
        <>
          <div>
            <div className="id-link">
              <Step at={at} props={props} onTaken={setTaken} />
            </div>
            <p className="muted id-status" aria-live="polite">
              {said}
            </p>
          </div>
          <p className="muted">{at.step === "compare" && at.refused ? t("无法登录：收到的信息无法验证。") : ""}</p>
        </>
      )}
    </IdentityPage>
  );
}

// ---- what the ways in end with

type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** What the person is in the city, in the words the product has for it: the highest office they hold, else what they are. */
export function standingWord(city: { readonly resident: boolean; readonly roles: readonly string[] }, t: Say): string {
  if (city.roles.includes("coordinator")) return t("协调者");
  if (city.roles.includes("curator")) return t("策展人");
  if (city.roles.includes("inviter")) return t("邀请人");
  return city.resident ? t("居民") : t("访客");
}

/** The card of an identity this device is about to become: its sigil, its name in the city, the end of its DID. */
export function Card({
  did,
  useName,
  t,
  i = 3,
}: {
  readonly did: string;
  readonly useName: ScanProps["useName"];
  readonly t: Say;
  readonly i?: number;
}): ReactNode {
  // Until the city says what they are called, the name is the end of the DID (shortName): the card says 这个身份.
  const name = useName(did, (n) => (n === shortName(did) ? "" : n));
  const short = `${did.slice(0, 12)}…${did.slice(-6)}`;
  return <WhoCard mark={did} name={name || t("这个身份")} line={short} i={i} />;
}

export interface WelcomeProps {
  readonly did: string;
  /** What came, row by row: the identity first. */
  readonly rows: readonly Row[];
  readonly note?: string;
  readonly useCity: ScanProps["useCity"];
  readonly useName: ScanProps["useName"];
  readonly go: (address: string) => void;
  readonly t: Say;
}

/**
 * 欢迎回来: the city's mark, the person's card, what came row by row and how they stand in the city as it reads
 * them (the row ticks itself once the city's chain is read), and 进入桌面.
 */
export function Welcome({ did, rows, note, useCity, useName, go, t }: WelcomeProps): ReactNode {
  const city = useCity((c) => c.did);
  const loaded = useCity((c) => c.loaded);
  const standing = useCity((c) => standingWord(c, t));
  // A tick for someone who lives here; a visitor's row says so without one.
  const resident = useCity((c) => c.resident);
  const name = useName(did, (n) => (n === shortName(did) ? "" : n));
  const all: Row[] = [
    ...rows,
    loaded
      ? { id: "city", label: t("本城"), state: resident ? "done" : "wait", text: standing }
      : { id: "city", label: t("本城"), state: "doing", text: t("正在读取") },
  ];
  return (
    <div className="jr">
      <DoneHead city={city} title={name ? t("欢迎回来，{name}", { name }) : t("欢迎回来")} />
      <Rows rows={all} label={t("登录进度")} i={2} />
      {note ? <p className="muted">{note}</p> : null}
      <div className="jr-acts">
        <button className="btn primary" type="button" onClick={() => go("/")}>
          {t("进入桌面")}
        </button>
      </div>
    </div>
  );
}
