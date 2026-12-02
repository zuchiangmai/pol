import { shortName } from "@pol/contract/names";
import type { MainProps, Source } from "@pol/ui";
import { Qr, Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useState } from "react";
import type { AccountItem, Receiving } from "../model.ts";
import { CityMark, DoneHead, enter, type Row, Rows, WhoCard } from "./journey.tsx";
import { type Chrome, cityName, EmbeddedNote, IdentityPage, type Net, type NetHooks, needsCity, type Words } from "./page.tsx";

export interface ReceiveFace extends Chrome, Net {
  /** Whether the upgrade's page is on this device (its row shows it), and any accounts kept in the keyring. */
  readonly hooks: {
    readonly upgradable: Source<boolean>;
    readonly accounts: Source<readonly AccountItem[]>;
  } & NetHooks;
  readonly switchAccount?: (did: string) => Promise<boolean>;
  readonly removeAccount?: (did: string, force?: boolean) => Promise<string | undefined>;
}

export type ReceiveProps = MainProps<ReceiveFace, "pol-identity">;

const NEW_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="10" cy="8" r="3.5" />
    <path d="M4 19c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5" />
    <path d="M19 8v6M16 11h6" />
  </svg>
);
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
const CITY_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="12" cy="12" r="8" />
    <path d="M4 12h16M12 4a12 12 0 0 1 0 16M12 4a12 12 0 0 0 0 16" />
  </svg>
);

export function ReceivePage(props: ReceiveProps): ReactNode {
  const {
    useUpgradable,
    useAccounts,
    useLink,
    useRegistration,
    need,
    switchAccount,
    removeAccount,
    embedded,
    useCity,
    usePanelInfo,
    renderFactorySlot,
    back,
    go,
    words,
    t,
  } = props;
  const upgradable = useUpgradable((on) => on);
  const accounts = useAccounts((list) => list);
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const [removing, setRemoving] = useState<string | null>(null);
  const city = useCity((c) => c.did);
  const name = cityName(
    useCity((c) => c.name),
    words,
  );
  const hasAccounts = accounts.length > 0 && switchAccount !== undefined;

  return (
    <IdentityPage title={words.kernel("登录")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="jr">
        {embedded ? <EmbeddedNote t={t} /> : null}
        <CityMark did={city} />
        <h2 {...enter(1, "center")}>{name}</h2>
        <p {...enter(2, "muted center")}>
          {hasAccounts ? t("选择本机已保存的账号，或用其他方式登录。") : t("在已登录设备上扫码，或用恢复密钥登录。")}
        </p>
        {hasAccounts ? (
          <ul {...enter(3, "jr-accounts")}>
            {accounts.map((acc) => {
              const label = acc.name ?? `…${acc.did.slice(-6)}`;
              const sub = acc.handle ?? `${acc.did.slice(0, 12)}…${acc.did.slice(-6)}`;
              const isRemoving = removing === acc.did;
              return (
                <li key={acc.did} className="jr-account">
                  {isRemoving && removeAccount ? (
                    <div className="jr-account-confirm">
                      <p>
                        {acc.recovery === "unsaved"
                          ? t("这个账号还没有保存恢复密钥，从本机移除后将永远无法找回。")
                          : t("从这台设备移除 {name}？下次登录需要用已登录设备扫码或使用恢复密钥。", { name: label })}
                      </p>
                      <div className="jr-account-acts">
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() => {
                            void removeAccount(acc.did, acc.recovery === "unsaved").then(() => setRemoving(null));
                          }}
                        >
                          {acc.recovery === "unsaved" ? t("放弃并移除") : t("确认移除")}
                        </button>
                        <button type="button" className="btn" onClick={() => setRemoving(null)}>
                          {t("取消")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="jr-account-row">
                      <button type="button" className="jr-account-enter" onClick={() => void switchAccount(acc.did)}>
                        <Sigil value={acc.did} size={44} />
                        <span className="jr-account-text">
                          <b>{label}</b>
                          <small>{sub}</small>
                        </span>
                        <i aria-hidden="true">›</i>
                      </button>
                      {removeAccount ? (
                        <button
                          type="button"
                          className="jr-account-rm"
                          aria-label={t("从本机移除 {name}", { name: label })}
                          onClick={() => setRemoving(acc.did)}
                        >
                          {t("移除")}
                        </button>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        <button
          {...enter(hasAccounts ? 4 : 3, "jr-choice")}
          type="button"
          disabled={down}
          onClick={() => (unregistered ? need() : go("/receive/scan"))}
        >
          <i>{QR_ICON}</i>
          <span>
            <b>{needsCity(t("扫码登录"), down, words)}</b>
            <span>{t("已经登录本城的手机或电脑")}</span>
          </span>
          <em>{t("最快")}</em>
        </button>
        <button
          {...enter(hasAccounts ? 5 : 4, "jr-choice")}
          type="button"
          disabled={down}
          onClick={() => (unregistered ? need() : go("/receive/city"))}
        >
          <i>{CITY_ICON}</i>
          <span>
            <b>{needsCity(t("其他城邦登录"), down, words)}</b>
            <span>{t("本浏览器已登录另一座城邦")}</span>
          </span>
        </button>
        <button {...enter(hasAccounts ? 6 : 5, "jr-choice")} type="button" onClick={() => go("/recover")}>
          <i>{KEY_ICON}</i>
          <span>
            <b>{t("恢复密钥登录")}</b>
            <span>{t("恢复单图片，或密码管理器里的密钥")}</span>
          </span>
        </button>
        <div {...enter(hasAccounts ? 7 : 6, "jr-acts")}>
          <p className="jr-aside">
            {t("还没有账号？")}
            <button className="link" type="button" onClick={() => go(hasAccounts ? "/new?add=1" : "/new")}>
              {t("注册新账号")}
            </button>
          </p>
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

/** 添加账户 (/receive/add): adds another identity alongside the ones already kept on this device. */
export function AddAccountPage(props: ReceiveProps): ReactNode {
  const { useLink, usePanelInfo, renderFactorySlot, back, go, words, t } = props;
  const down = useLink((link) => link === "down");
  return (
    <IdentityPage title={t("添加账户")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="jr">
        <h2 {...enter(0)}>{t("添加另一个账号")}</h2>
        <p {...enter(1, "muted")}>{t("当前账号会保留在这台设备上，随时可以切回。")}</p>
        <button {...enter(2, "jr-choice")} type="button" onClick={() => go("/new?add=1")}>
          <i>{NEW_ICON}</i>
          <span>
            <b>{t("注册新账号")}</b>
            <span>{t("取一个名字，创建新的账号")}</span>
          </span>
        </button>
        <button {...enter(3, "jr-choice")} type="button" disabled={down} onClick={() => go("/receive/scan")}>
          <i>{QR_ICON}</i>
          <span>
            <b>{needsCity(t("扫码登录"), down, words)}</b>
            <span>{t("已经登录本城的手机或电脑")}</span>
          </span>
          <em>{t("最快")}</em>
        </button>
        <button {...enter(4, "jr-choice")} type="button" disabled={down} onClick={() => go("/receive/city")}>
          <i>{CITY_ICON}</i>
          <span>
            <b>{needsCity(t("其他城邦登录"), down, words)}</b>
            <span>{t("本浏览器已登录另一座城邦")}</span>
          </span>
        </button>
        <button {...enter(5, "jr-choice")} type="button" onClick={() => go("/recover")}>
          <i>{KEY_ICON}</i>
          <span>
            <b>{t("恢复密钥登录")}</b>
            <span>{t("恢复单图片，或密码管理器里的密钥")}</span>
          </span>
        </button>
      </div>
    </IdentityPage>
  );
}

export function WaysPage(props: ReceiveProps): ReactNode {
  return <ReceivePage {...props} />;
}

const CODE_MS = 5 * 60_000;

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export interface ScanFace extends Chrome {
  readonly hooks: { readonly receiving: Source<Receiving>; readonly said: Source<string> };
  readonly again: () => void;
  readonly yes: () => Promise<boolean>;
  readonly no: () => void;
  readonly enter?: (address?: string) => void;
  readonly saveNickname?: (nickname: string) => Promise<void>;
  readonly copy: (text: string) => Promise<boolean>;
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
          {at.replaces ? <p className="muted">{t("现在的身份会保留在这台设备上，随时可以切回。")}</p> : null}
          {at.refused ? (
            <Again again={again} words={words} />
          ) : (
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
          )}
        </div>
      );
  }
}

export function ScanPage(props: ScanProps): ReactNode {
  const { useReceiving, useSaid, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const at = useReceiving((r) => r);
  const said = useSaid((s) => s);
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

type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export function standingWord(city: { readonly resident: boolean; readonly roles: readonly string[] }, t: Say): string {
  if (city.roles.includes("coordinator")) return t("协调者");
  if (city.roles.includes("curator")) return t("策展人");
  if (city.roles.includes("inviter")) return t("邀请人");
  return city.resident ? t("居民") : t("访客");
}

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
  const name = useName(did, (n) => (n === shortName(did) ? "" : n));
  const short = `${did.slice(0, 12)}…${did.slice(-6)}`;
  return <WhoCard mark={did} name={name || t("这个身份")} line={short} i={i} />;
}

export interface WelcomeProps {
  readonly did: string;
  readonly rows: readonly Row[];
  readonly note?: string;
  readonly useCity: ScanProps["useCity"];
  readonly useName: ScanProps["useName"];
  readonly go: (address: string) => void;
  readonly enter?: (address?: string) => void;
  readonly saveNickname?: (nickname: string) => Promise<void>;
  readonly t: Say;
}

export function Welcome({ did, rows, note, useCity, useName, go, enter: enterDesk, saveNickname, t }: WelcomeProps): ReactNode {
  const city = useCity((c) => c.did);
  const loaded = useCity((c) => c.loaded);
  const standing = useCity((c) => standingWord(c, t));
  const resident = useCity((c) => c.resident);
  const name = useName(did, (n) => (n === shortName(did) ? "" : n));
  const [nickname, setNickname] = useState("");
  const [saving, setSaving] = useState(false);
  const all: Row[] = [
    ...rows,
    loaded
      ? { id: "city", label: t("本城"), state: resident ? "done" : "wait", text: standing }
      : { id: "city", label: t("本城"), state: "doing", text: t("正在读取") },
  ];
  const finish = async (): Promise<void> => {
    const clean = nickname.trim();
    if (clean !== "" && saveNickname) {
      setSaving(true);
      await saveNickname(clean).catch(() => undefined);
    }
    if (enterDesk) enterDesk("/");
    else go("/");
  };
  return (
    <div className="jr">
      <DoneHead city={city} title={name ? t("欢迎回来，{name}", { name }) : t("欢迎回来")} />
      <Rows rows={all} label={t("登录进度")} i={2} />
      {loaded && name === "" ? (
        <div className="jr-field jr-nick">
          <label className="jr-field-tag" htmlFor="welcome-nickname">
            {t("昵称")}
          </label>
          <input
            id="welcome-nickname"
            type="text"
            name="nickname"
            autoComplete="nickname"
            maxLength={40}
            placeholder={t("在本城的昵称（选填）")}
            aria-label={t("昵称")}
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
          />
        </div>
      ) : null}
      {note ? <p className="muted">{note}</p> : null}
      <div className="jr-acts">
        <button className="btn primary" type="button" disabled={saving} onClick={() => void finish()}>
          {t("进入桌面")}
        </button>
      </div>
    </div>
  );
}
