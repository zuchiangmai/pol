/* 设置's 身份 section (pol): the person on this device, where their recovery key is, connecting a new device, their
   identity number and public key, and signing out. It fills V0.2's place hall.section, as V0.2's identity app did;
   its api comes from the shell, which holds the keys (zumind 0121): the view never sees the signing key, and sees
   the recovery key only while it is unsaved. The person keeps one key, the recovery key; the password manager is
   where it is kept, so saving it there is the one button of its page. The browser offers to save a username (the
   identity number) and a password (the key) sent in a form; the key is then filled back once to check, and the
   device drops its copy. Words after Apple's settings: one primary button, a line under a group only where a
   consequence is not plain. */
import type { IdentityApi, IdentityMe, RecoveryState } from "@pol/app-kit/views/identity";
import { type FormEvent, type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import type { ViewOs } from "../../os.ts";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { sigil } from "../../v02/lib/sigil.js";
import "./identity.css";

const t = domain("pol-identity");

/** What hall.section is given (packages/ui/src/views/hall/view.jsx). */
interface Owner {
  readonly section?: string;
  readonly place?: string;
  readonly sub?: string;
  readonly home?: string;
}

type Props = { readonly os: ViewOs; readonly api: IdentityApi } & Owner;

function useWatch(api: IdentityApi): void {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => api.watch(bump), [api]);
}

export function IdentitySection({ os, api, section, place, sub = "", home = "/settings/hall" }: Props) {
  useWatch(api);
  if (section !== "me" || place !== "pane") return null;
  const me = api.me();
  if (!me) return <p className="meta">{t("这台设备上还没有身份。")}</p>;
  const base = `${home}/me`;
  if (sub === "key/check" && api.recovery() === "unsaved") return <CheckPage api={api} me={me} base={base} />;
  if (sub === "key" || sub === "key/check") return <RecoveryPage api={api} me={me} base={base} />;
  return <Overview os={os} api={api} me={me} base={base} />;
}

const stateOf = (s: RecoveryState): { readonly text: string; readonly warn: boolean } =>
  s === "unsaved" ? { text: t("未保存"), warn: true } : s === "saved" ? { text: t("已保存"), warn: false } : { text: t("不在本机"), warn: false };

const Go = () => (
  <i className="hl-go" aria-hidden="true">
    ›
  </i>
);

function Overview({ os, api, me, base }: { os: ViewOs; api: IdentityApi; me: IdentityMe; base: string }) {
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [said, setSaid] = useState("");
  const state = stateOf(api.recovery());
  const leave = async (): Promise<void> => {
    const why = api.signOutRefusal();
    if (why !== undefined) return setSaid(why);
    if (!leaving) return setLeaving(true);
    const refused = await api.signOut();
    if (refused !== undefined) setSaid(refused);
  };
  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      os.toast(t("已复制"));
    } catch {
      os.toast(t("复制失败"), true);
    }
  };
  return (
    <div className="me-sec">
      <div className="me-card">
        {/* the sigil is markup the page's own code draws from the identity number */}
        <span className="me-sigil">
          <Raw html={sigil(me.did, 64)} />
        </span>
        <b className="grow">{me.name ?? t("还没有名字")}</b>
        <button type="button" className="link" onClick={() => os.go("garden")}>
          {t("编辑")}
        </button>
      </div>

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
        <li>
          <button type="button" className="me-row" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="grow">{t("身份号与公钥")}</span>
            <Go />
          </button>
        </li>
        {open ? (
          <>
            <li className="me-key">
              <span>{t("身份号")}</span>
              <code>{me.did}</code>
              <button type="button" className="link" onClick={() => void copy(me.did)}>
                {t("复制")}
              </button>
            </li>
            <li className="me-key">
              <span>{t("公钥")}</span>
              <code>{me.publicKey}</code>
              <button type="button" className="link" onClick={() => void copy(me.publicKey)}>
                {t("复制")}
              </button>
            </li>
          </>
        ) : null}
      </ul>

      <ul className="plain set hl-rows me-out">
        <li>
          <button type="button" className="me-row me-danger" onClick={() => void leave()}>
            {leaving ? t("再点一次：这台设备将不再有这个身份") : t("从本机退出…")}
          </button>
        </li>
      </ul>
      {said ? <p className="hl-foot me-warn">{said}</p> : null}
    </div>
  );
}

function Status({ title, line, tone }: { title: string; line: string; tone: "ok" | "warn" | "plain" }) {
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

/** A link the page follows by itself: the shell takes a link to one of its pages and moves there. */
function useFollow(): [React.RefObject<HTMLAnchorElement | null>, () => void] {
  const ref = useRef<HTMLAnchorElement | null>(null);
  return [ref, () => ref.current?.click()];
}

function RecoveryPage({ api, me, base }: { api: IdentityApi; me: IdentityMe; base: string }) {
  const [shown, setShown] = useState(false);
  const [toCheck, follow] = useFollow();
  const state = api.recovery();
  if (state === "saved") return <Status tone="ok" title={t("已保存到密码管理器")} line={t("本机已删除副本。换设备时，在登录页填入。")} />;
  if (state === "elsewhere") return <Status tone="plain" title={t("本机不保留恢复密钥")} line={t("换设备时，从你的密码管理器里填入。")} />;
  const key = api.recoveryKey() ?? "";
  const save = (e: FormEvent): void => {
    e.preventDefault();
    // Where the browser has a way to be asked (Chrome), it is asked; elsewhere the form leaving the page tells it.
    const Credential = (globalThis as { PasswordCredential?: new (data: { id: string; password: string; name?: string }) => Credential }).PasswordCredential;
    if (Credential) {
      const data = me.name ? { id: me.did, password: key, name: me.name } : { id: me.did, password: key };
      void navigator.credentials?.store(new Credential(data)).catch(() => undefined);
    }
    follow();
  };
  const hidden: ReactNode = (
    <>
      <input className="me-hidden" type="text" name="username" autoComplete="username" value={me.did} readOnly tabIndex={-1} aria-hidden="true" />
      <input className="me-hidden" type="password" name="password" autoComplete="new-password" value={key} readOnly tabIndex={-1} aria-hidden="true" />
    </>
  );
  return (
    <div className="me-sec">
      <Status tone="warn" title={t("还没保存")} line={t("换设备或设备丢失时，用它找回身份。")} />
      {shown ? (
        <p className="me-keytext">
          <code>{key}</code>
        </p>
      ) : null}
      <form className="me-save" onSubmit={save} autoComplete="on">
        {hidden}
        <p className="hl-foot">{t("存好并核对后，本机会删除这份副本。")}</p>
        <button type="submit" className="btn primary me-wide">
          {t("存到密码管理器")}
        </button>
        {shown ? (
          <a className="btn me-wide" href={`${base}/key/check`}>
            {t("我已抄下，去核对")}
          </a>
        ) : (
          <button type="button" className="btn me-wide" onClick={() => setShown(true)}>
            {t("显示恢复密钥")}
          </button>
        )}
      </form>
      <a ref={toCheck} href={`${base}/key/check`} hidden>
        {t("核对")}
      </a>
    </div>
  );
}

function CheckPage({ api, me, base }: { api: IdentityApi; me: IdentityMe; base: string }) {
  const [said, setSaid] = useState("");
  const field = useRef<HTMLInputElement | null>(null);
  const [toKey, follow] = useFollow();
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const result = await api.confirm(field.current?.value ?? "");
    if (result === "saved") {
      if (field.current) field.current.value = "";
      follow();
      return;
    }
    setSaid(result === "empty" ? t("请填入恢复密钥") : t("恢复密钥不匹配"));
  };
  return (
    <form className="me-sec me-check" onSubmit={(e) => void submit(e)}>
      <p className="me-lead">{t("从密码管理器填入刚存的恢复密钥。")}</p>
      <input className="me-hidden" type="text" name="username" autoComplete="username" value={me.did} readOnly tabIndex={-1} aria-hidden="true" />
      <input
        ref={field}
        className="field me-field"
        type="password"
        name="password"
        autoComplete="current-password"
        placeholder={t("恢复密钥，或它的最后 {n} 位", { n: 6 })}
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
      <a ref={toKey} href={`${base}/key`} hidden>
        {t("恢复密钥")}
      </a>
    </form>
  );
}
