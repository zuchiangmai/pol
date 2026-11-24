// 设置's 身份 section: the active person on this device, where their recovery
// key is, connecting a new device, their identity number and public key,
// signing out (returning to a clean new-user view while keeping the account in
// this device's keyring), and permanently removing the account from this
// device (two-tap confirmation with no recovery-key re-entry for saved
// accounts; recovery-key warning + force option for unsaved ones).

import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useState } from "react";
import type { Person, RecoveryCheck, RecoveryState } from "../model.ts";
import { KeyText, Prove, SheetSave, type SheetTools, type Way } from "./keeping.tsx";
import type { Net, NetHooks, Words } from "./page.tsx";
import { username } from "./remember.tsx";
import "./section.css";

export interface SectionFace extends Net {
  readonly hooks: { readonly person: Source<Person | undefined> } & NetHooks;
  readonly recoveryKey: () => string | undefined;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  /** Signs out to a clean new-user view while keeping the account in this device's keyring. */
  readonly signOut: () => Promise<string | undefined>;
  /** Permanently removes the active account and its local stores from this device. */
  readonly removeAccount?: (force?: boolean) => Promise<string | undefined>;
  readonly copy: (text: string) => Promise<boolean>;
  readonly paste: () => Promise<string | undefined>;
  readonly sheet: SheetTools;
  readonly words: Words;
  readonly garden: () => void;
}

export interface HallSectionOwner {
  readonly section: string;
  readonly place: string;
  readonly sub?: string;
  readonly home?: string;
}

export type SectionProps = Omit<MainProps<SectionFace, "pol-identity">, "sub"> & HallSectionOwner;
type T = SectionProps["t"];

export function IdentitySection(props: SectionProps): ReactNode {
  const { usePerson, section, place, sub = "", home = "/settings/hall", t } = props;
  const person = usePerson((p) => p);
  if (section !== "me" || place !== "pane") return null;
  if (!person) return <p className="meta">{t("这台设备上还没有身份。")}</p>;
  const base = `${home}/me`;
  if (sub === "key/check" && (person.recovery === "unsaved" || person.recovery === "kept"))
    return <CheckPage {...props} person={person} base={base} />;
  if (sub === "key" || sub === "key/check") return <RecoveryPage {...props} person={person} base={base} />;
  return <Overview {...props} person={person} base={base} />;
}

type Inner = SectionProps & { readonly person: Person; readonly base: string };

const stateOf = (s: RecoveryState, due: boolean, t: T): { readonly text: string; readonly warn: boolean } =>
  s === "unsaved"
    ? { text: t("还没确认"), warn: true }
    : due
      ? { text: t("请确认"), warn: true }
      : s === "kept"
        ? { text: t("已确认"), warn: false }
        : s === "saved"
          ? { text: t("已保存"), warn: false }
          : { text: t("不在本机"), warn: false };

const Go = (): ReactNode => (
  <i className="hl-go" aria-hidden="true">
    ›
  </i>
);

function Overview({ person, base, signOut, removeAccount, copy, garden, toast, useRegistration, need, t }: Inner): ReactNode {
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const [removing, setRemoving] = useState(false);
  const [said, setSaid] = useState("");
  const state = stateOf(person.recovery, person.due, t);
  const confirmRemove = async (force: boolean): Promise<void> => {
    if (!removeAccount) return;
    const refused = await removeAccount(force);
    if (refused !== undefined) setSaid(refused);
  };
  const take = async (text: string): Promise<void> => {
    if (await copy(text)) toast(t("已复制"));
    else toast(t("复制失败"), true);
  };
  return (
    <div className="me-sec">
      <div className="me-card">
        <span className="me-sigil">
          <Sigil value={person.did} size={64} />
        </span>
        <b className="grow">{person.name ?? t("还没有名字")}</b>
        <button type="button" className="link" onClick={garden}>
          {t("编辑")}
        </button>
      </div>
      {unregistered ? (
        <ul className="plain set hl-rows">
          <li>
            <button type="button" className="me-row" onClick={need}>
              <span className="grow">{t("PLC 注册")}</span>
              <span className="meta me-unregistered">{t("未注册")}</span>
              <Go />
            </button>
          </li>
        </ul>
      ) : null}

      <h3 className="hl-sub">{t("找回方式")}</h3>
      <ul className="plain set hl-rows">
        <li>
          <a className="me-row" href={`${base}/key`}>
            <span className="grow">{t("恢复密钥")}</span>
            <span className={state.warn ? "meta me-warn" : "meta"}>{state.text}</span>
            <Go />
          </a>
        </li>
      </ul>
      <p className="hl-foot">{t("换设备或设备丢失时，用它找回身份。")}</p>

      <h3 className="hl-sub">{t("设备")}</h3>
      <ul className="plain set hl-rows">
        <li>
          <a className="me-row" href="/give">
            <span className="grow">{t("连接新设备")}</span>
            <Go />
          </a>
        </li>
      </ul>

      <h3 className="hl-sub">{t("高级")}</h3>
      <ul className="plain set hl-rows">
        <li className="me-key">
          <span>{t("身份号")}</span>
          <code>{person.did}</code>
          <button type="button" className="link" onClick={() => void take(person.did)}>
            {t("复制")}
          </button>
        </li>
        <li className="me-key">
          <span>{t("公钥")}</span>
          <code>{person.publicKey}</code>
          <button type="button" className="link" onClick={() => void take(person.publicKey)}>
            {t("复制")}
          </button>
        </li>
      </ul>

      <ul className="plain set hl-rows me-out">
        <li>
          <button type="button" className="me-row" onClick={() => void signOut()}>
            <span className="grow">{t("退出登录")}</span>
          </button>
        </li>
      </ul>
      <p className="hl-foot">{t("回到未登录的新用户视角。这个账户仍保留在本机，点登录即可切回。")}</p>

      {removeAccount ? (
        removing ? (
          <div className={person.recovery === "unsaved" ? "me-confirm warn" : "me-confirm"}>
            {person.recovery === "unsaved" ? (
              <>
                <b>{t("恢复密钥还没保存")}</b>
                <p>{t("这台设备握着唯一的恢复密钥。现在从本机移除，将永远无法找回这个身份。")}</p>
                <div className="me-confirm-acts">
                  <a className="btn primary" href={`${base}/key`}>
                    {t("先去保存恢复密钥")}
                  </a>
                  <button type="button" className="btn danger" onClick={() => void confirmRemove(true)}>
                    {t("放弃这个身份，直接移除")}
                  </button>
                  <button type="button" className="btn" onClick={() => setRemoving(false)}>
                    {t("取消")}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>{t("从这台设备移除后，本机的钥匙和数据都会清除。下次在这台设备上登录，需要用已登录的设备扫码或使用恢复密钥。")}</p>
                <div className="me-confirm-acts">
                  <button type="button" className="btn danger" onClick={() => void confirmRemove(false)}>
                    {t("确认从本机移除")}
                  </button>
                  <button type="button" className="btn" onClick={() => setRemoving(false)}>
                    {t("取消")}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <ul className="plain set hl-rows me-remove">
            <li>
              <button type="button" className="me-row me-danger" onClick={() => setRemoving(true)}>
                {t("从本机移除此账户…")}
              </button>
            </li>
          </ul>
        )
      ) : null}
      {said ? <p className="hl-foot me-warn">{said}</p> : null}
    </div>
  );
}

function Status({ title, line, tone }: { title: string; line: string; tone: "ok" | "warn" | "plain" }): ReactNode {
  return (
    <div className="me-status">
      <i className={`me-badge ${tone}`} aria-hidden="true">
        {tone === "ok" ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 12.5l4 4L18 8" />
          </svg>
        ) : (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="8" cy="15" r="4" />
            <path d="M11 12l9-9M17 6l3 3" />
          </svg>
        )}
      </i>
      <span>
        <b>{title}</b>
        <span className="meta">{line}</span>
      </span>
    </div>
  );
}

const dayOf = (at: number): string => fmt.date(at);

function RecoveryPage({ person, base, recoveryKey, copy, sheet, go, toast, words, t }: Inner): ReactNode {
  const [shown, setShown] = useState(false);
  if (person.recovery === "saved")
    return <Status tone="ok" title={t("已保存到密码管理器")} line={t("本机已删除副本。换设备时，在登录页填入。")} />;
  if (person.recovery === "elsewhere")
    return <Status tone="plain" title={t("本机不保留恢复密钥")} line={t("换设备时，从你的密码管理器里填入。")} />;
  const key = recoveryKey() ?? "";
  const kept = person.recovery === "kept" && !person.due;
  const check = (): void => go(`${base}/key/check`);
  const take = async (text: string): Promise<void> => {
    if (await copy(text)) toast(words.kernel("已复制"));
    else toast(t("复制失败"), true);
  };
  const visible = shown || !kept;
  return (
    <div className="me-sec kp-set">
      <div className={kept ? "kp-state ok" : "kp-state warn"}>
        <i aria-hidden="true">{kept ? "✓" : "!"}</i>
        <span>
          <b>{kept ? t("你拿得回这把密钥") : person.recovery === "kept" ? t("该确认一次了") : t("还没确认存好")}</b>
          <small>
            {kept && person.checked !== null
              ? t("上次确认：{day} · 本机也留着一份", { day: dayOf(person.checked) })
              : t("存好以后取回来确认一次，换设备时才找得回身份")}
          </small>
        </span>
        <button type="button" className={kept ? "btn" : "btn primary"} onClick={check}>
          {kept ? t("再确认一次") : t("去确认")}
        </button>
      </div>
      <div className="kp-line">
        {visible ? (
          <KeyText text={key} />
        ) : (
          <p className="kp-key">{`${key.slice(0, key.indexOf(":") + 1)}•••• •••• •••• •••• ${key.slice(-4)}`}</p>
        )}
        <span>
          {kept ? (
            <button type="button" className="link" onClick={() => setShown(!shown)}>
              {shown ? t("隐藏") : t("显示")}
            </button>
          ) : null}
          <button type="button" className="link" onClick={() => void take(key)}>
            {t("复制")}
          </button>
        </span>
      </div>
      <div className="kp-two">
        <section className="kp-way-card main">
          <h4>{t("存进密码管理器")}</h4>
          <p>
            {t("复制密钥，在密码管理器里新建一条：网站 {site}，用户名 {name}，密码粘贴密钥。", {
              site: sheet.site,
              name: username(person),
            })}
          </p>
          <span className="kp-acts">
            <button type="button" className="btn primary" onClick={() => void take(key)}>
              {t("复制密钥")}
            </button>
            <button type="button" className="link" onClick={() => void take(username(person))}>
              {t("复制用户名")}
            </button>
          </span>
        </section>
        <section className="kp-way-card">
          <h4>{t("保存恢复单图片")}</h4>
          <p>{t("一张图：账号、密钥和二维码。存进相册或文件，换设备时选这张图就能找回。")}</p>
          <span className="kp-acts">
            <SheetSave person={person} recoveryKey={key} tools={sheet} bare t={t} />
          </span>
        </section>
      </div>
      <p className="hl-foot">{t("换设备或设备丢失时，用它找回身份。不要发给任何人。")}</p>
    </div>
  );
}

function CheckPage(props: Inner): ReactNode {
  const { person, base, sheet, go, toast, t } = props;
  const [way, setWay] = useState<Way>("manager");
  return (
    <div className="me-sec kp">
      <p className="me-lead">{t("从你存的地方取回来。")}</p>
      <Prove
        {...props}
        person={person}
        way={way}
        onWay={setWay}
        tools={sheet}
        onProved={() => {
          toast(t("确认好了：你拿得回这把密钥。"));
          go(`${base}/key`);
        }}
      >
        <a className="btn link" href={`${base}/key`}>
          {t("取消")}
        </a>
      </Prove>
    </div>
  );
}
