// 设置's 身份 section: the person on this device, where their recovery key is,
// connecting a new device, their identity number and public key, and signing
// out. It fills the place 设置 leaves, hall.section, before 服务, as V0.2's
// identity app did. The page never sees the signing key, and sees the
// recovery key only while this device keeps it (zumind 0121). The person keeps
// one key, the recovery key; the password manager is where it is kept, so
// saving it there is the one button of its page (remember.tsx asks Chrome and
// Safari alike). The key is then filled back once to check. The device that
// made the identity keeps its copy, to show again (owner 2026-11-21: people
// forget it); signing out takes it, so the key is filled back first. Words
// after Apple's settings: one primary button, a line under a group only where
// a consequence is not plain; everything shown at once, nothing to unfold.
// While the directory lacks the identity on this device, a row under the
// person's card says so (PLC 注册 · 未注册) and asks for the recovery key, as
// the owner's canvas 「身份未注册：提示与恢复」 has it.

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
  /** Why signing out is refused now; undefined when it is not. */
  readonly signOutRefusal: () => string | undefined;
  /** Signs out of this device; the reason when it is refused. */
  readonly signOut: () => Promise<string | undefined>;
  readonly copy: (text: string) => Promise<boolean>;
  /** What the clipboard holds; undefined when the browser does not say. */
  readonly paste: () => Promise<string | undefined>;
  /** The 恢复单: made, kept and read back. */
  readonly sheet: SheetTools;
  /** V0.2's domains, as the row binds them. */
  readonly words: Words;
  /** 花园, where the name and the card are written. */
  readonly garden: () => void;
}

/**
 * What 设置 gives each section it draws in hall.section: the section shown ("me" for this one), where it is drawn
 * ("nav", the side list; "pane", the section), the part of the address inside the section, and where 设置 is. 设置
 * declares it (packages/app-hall/src/model.ts HallSectionOwner); this package does not depend on 设置's, so it is
 * written here as 设置 gives it, and only read.
 */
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

function Overview({ person, base, signOutRefusal, signOut, copy, garden, toast, useRegistration, need, t }: Inner): ReactNode {
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const [leaving, setLeaving] = useState(false);
  const [said, setSaid] = useState("");
  const state = stateOf(person.recovery, person.due, t);
  const leave = async (): Promise<void> => {
    const why = signOutRefusal();
    if (why !== undefined) return setSaid(why);
    if (!leaving) return setLeaving(true);
    const refused = await signOut();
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
          <button type="button" className="me-row me-danger" onClick={() => void leave()}>
            {leaving ? t("再点一次：这台设备将不再有这个身份") : t("从本机退出…")}
          </button>
        </li>
      </ul>
      {said ? <p className="hl-foot me-warn">{said}</p> : null}
      {said && person.recovery === "kept" ? (
        <a className="btn me-wide" href={`${base}/key/check`}>
          {t("核对恢复密钥")}
        </a>
      ) : null}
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

/** The day, in the person's language and their way of writing dates. */
const dayOf = (at: number): string => fmt.date(at);

/**
 * 恢复密钥 in 设置 (owner 2026-11-22): first where it stands (你拿得回这把密钥 since a date, or 还没确认存好), with the
 * one thing to do about it beside it; then the key, hidden once it was shown kept; then the two ways to keep it side by
 * side, the password manager first and drawn as the main one.
 */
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

/** 确认存好了, from 设置: the key from where it was kept, then back to 恢复密钥, which says since when. */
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
