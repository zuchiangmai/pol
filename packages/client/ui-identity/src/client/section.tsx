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
import { Sigil } from "@pol/ui-kit/figures";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import type { Person, RecoveryCheck, RecoveryState } from "../model.ts";
import type { Net, NetHooks } from "./page.tsx";
import { KeyForm, SAVE_ASKED, username } from "./remember.tsx";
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
    ? { text: t("未保存"), warn: true }
    : due
      ? { text: t("请确认"), warn: true }
      : s === "saved" || s === "kept"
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

function RecoveryPage({ person, base, recoveryKey, t }: Inner): ReactNode {
  const [shown, setShown] = useState(false);
  const [asked, setAsked] = useState(false);
  if (person.recovery === "saved")
    return <Status tone="ok" title={t("已保存到密码管理器")} line={t("本机已删除副本。换设备时，在登录页填入。")} />;
  if (person.recovery === "elsewhere")
    return <Status tone="plain" title={t("本机不保留恢复密钥")} line={t("换设备时，从你的密码管理器里填入。")} />;
  const key = recoveryKey() ?? "";
  const kept = person.recovery === "kept";
  return (
    <div className="me-sec">
      {kept ? (
        <Status tone="ok" title={t("已保存")} line={t("本机也留着一份，忘了可以在这里再看、再存。")} />
      ) : (
        <Status tone="warn" title={t("还没保存")} line={t("换设备或设备丢失时，用它找回身份。")} />
      )}
      {shown ? (
        <p className="me-keytext">
          <code>{key}</code>
        </p>
      ) : null}
      <KeyForm className="me-save" account={username(person)} password={key} name={person.name} onSent={() => setAsked(true)}>
        <p className="hl-foot">{kept ? t("存好后，可以从密码管理器填入核对一次。") : t("存好后，从密码管理器填入核对一次。")}</p>
        <button type="submit" className="btn primary me-wide">
          {t("存到密码管理器")}
        </button>
        {asked ? (
          <p className="hl-foot" aria-live="polite">
            {t(SAVE_ASKED)}
          </p>
        ) : null}
        {shown ? null : (
          <button type="button" className="btn me-wide" onClick={() => setShown(true)}>
            {t("显示恢复密钥")}
          </button>
        )}
        <a className="btn me-wide" href={`${base}/key/check`}>
          {t("核对恢复密钥")}
        </a>
      </KeyForm>
    </div>
  );
}

function CheckPage({ person, base, confirm, go, t }: Inner): ReactNode {
  const [said, setSaid] = useState("");
  const field = useRef<HTMLInputElement | null>(null);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const result = await confirm(field.current?.value ?? "");
    if (result === "saved") {
      if (field.current) field.current.value = "";
      go(`${base}/key`);
      return;
    }
    setSaid(result === "empty" ? t("请填入恢复密钥") : t("恢复密钥不匹配"));
  };
  return (
    <form className="me-sec me-check" onSubmit={(e) => void submit(e)}>
      <p className="me-lead">{t("从密码管理器填入刚存的恢复密钥。")}</p>
      <input
        className="me-hidden"
        type="text"
        name="username"
        autoComplete="username"
        value={username(person)}
        readOnly
        tabIndex={-1}
        aria-hidden="true"
      />
      <input
        ref={field}
        className="field me-field"
        type="password"
        name="password"
        autoComplete="current-password"
        placeholder={t("粘贴或输入完整的恢复密钥")}
        aria-label={t("恢复密钥")}
        spellCheck={false}
      />
      {said ? <p className="hl-foot me-warn">{said}</p> : null}
      <button type="submit" className="btn primary me-wide">
        {t("核对")}
      </button>
      <a className="btn me-wide" href={`${base}/key`}>
        {t("取消")}
      </a>
    </form>
  );
}
