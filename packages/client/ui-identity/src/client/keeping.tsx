// The two ways to keep the recovery key, and the way to show it was kept
// (owner 2026-11-22: 二选一, 保存为图片 as large as the other, the password
// manager first and chosen at the start, with no word that says which is
// better): the parts the pages that save or check the key share (key.tsx,
// section.tsx, verify.tsx).
// - 密码管理器: the key, 复制密钥, and how to file it: the site, the username
//   (the handle and the DID, remember.tsx username), the key as the password.
//   The person pastes it themselves: a browser's own 「保存密码？」 is not
//   counted on (it shows in no private window, nor once dismissed a few times).
// - 恢复单图片: the picture of sheet.ts, shown as it will be kept, and kept by
//   the system's share sheet or a download.
// - Showing it was kept: the key filled back from the password manager or
//   pasted, or the picture chosen and its QR code read on this device.

import type { ChangeEvent, FormEvent, MouseEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import { NO_MATCH, readSheet } from "../recovery.ts";
import type { Words } from "./page.tsx";
import { username } from "./remember.tsx";
import { grouped } from "./sheet.ts";
import "./keeping.css";

export type Way = "manager" | "sheet";

/** What the page is given to make, keep and read the picture (client/index.ts, over sheet.ts and @pol/ui/qr). */
export interface SheetTools {
  /** The site's host, for the password manager's 网站 and the sheet. */
  readonly site: string;
  /** The 恢复单 of the person on this device, as a PNG. */
  make(person: Person, key: string): Promise<Blob>;
  /** The file name it is saved under. */
  fileName(person: Person): string;
  /** Whether the system's share sheet takes it (a phone, which saves it to the photos from there). */
  canShare(blob: Blob, name: string): boolean;
  /** Hands it to the share sheet; rejects when the person closed it. */
  share(blob: Blob, name: string): Promise<void>;
  /** The text of the QR code in a picture the person chose; undefined when it holds none. */
  read(file: Blob): Promise<string | undefined>;
}

type T = (text: string, values?: Record<string, string | number>) => string;

/** The old version's key, or person-os's backup code: not the new one. */
const OLD_KEY = /sibian-key-[12]:|^PC[1-9A-HJ-NP-Za-km-z]{50}$/;

const VAULT = (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width="18"
    height="18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="3" y="5" width="18" height="14" rx="3" />
    <circle cx="12" cy="12" r="3" />
    <path d="M12 9v-1M12 16v-1M15 12h1M8 12h1" />
  </svg>
);
const PICTURE = (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width="18"
    height="18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <circle cx="9" cy="10" r="1.8" />
    <path d="M21 16l-5-5-8 9" />
  </svg>
);
const SCAN = (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width="26"
    height="26"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
  >
    <path d="M4 8V5h3M20 8V5h-3M4 16v3h3M20 16v3h-3" />
    <rect x="8" y="8" width="8" height="8" rx="1" />
  </svg>
);

/** The two ways, side by side and the same size: 密码管理器 first and chosen (owner 2026-11-22 / 2026-11-25), 恢复单图片 beside it. */
export function Ways({ way, onWay, t }: { readonly way: Way; readonly onWay: (way: Way) => void; readonly t: T }): ReactNode {
  return (
    <fieldset className="kp-ways" aria-label={t("保存方式")}>
      <button type="button" aria-pressed={way === "manager"} className="kp-way" onClick={() => onWay("manager")}>
        {VAULT}
        {t("密码管理器")}
      </button>
      <button type="button" aria-pressed={way === "sheet"} className="kp-way" onClick={() => onWay("sheet")}>
        {PICTURE}
        {t("恢复单图片")}
      </button>
    </fieldset>
  );
}

/** The key in groups of four, its curve set apart. */
export function KeyText({ text }: { readonly text: string }): ReactNode {
  const g = grouped(text);
  const at = g.indexOf(":");
  return (
    <p className="kp-key">
      <span className="kp-curve">{g.slice(0, at + 1)}</span>
      {g.slice(at + 1)}
    </p>
  );
}

export interface ManagerProps {
  readonly person: Person;
  readonly recoveryKey: string;
  readonly site: string;
  readonly copy: (text: string) => Promise<boolean>;
  /** After the key was copied. */
  readonly onCopied?: () => void;
  readonly words: Words;
  readonly t: T;
}

/** 密码管理器: the key, 复制密钥, and the three things to fill in. */
export function Manager({ person, recoveryKey, site, copy, onCopied, words, t }: ManagerProps): ReactNode {
  const [copied, setCopied] = useState<"key" | "name" | "">("");
  const [said, setSaid] = useState("");
  // Said at once, as the press lands; taken back if the browser would not copy.
  const take = async (what: "key" | "name"): Promise<void> => {
    setCopied(what);
    setSaid("");
    if (what === "key") onCopied?.();
    if (!(await copy(what === "key" ? recoveryKey : username(person)))) {
      setCopied("");
      setSaid(t("无法复制，请手动选择密钥。"));
    }
  };
  return (
    <div className="kp-manager">
      <div className="kp-card">
        <KeyText text={recoveryKey} />
        <button type="button" className={copied === "key" ? "kp-copy done" : "kp-copy"} onClick={() => void take("key")}>
          {copied === "key" ? words.kernel("已复制") : t("复制密钥")}
        </button>
      </div>
      <p className="kp-hint">{t("打开系统的「密码」应用或密码管理器，新建一条网站密码：")}</p>
      <ol className="kp-fill">
        <li>
          <span>{t("网站")}</span>
          <code>{site}</code>
        </li>
        <li>
          <span>{t("用户名")}</span>
          <code>{username(person)}</code>
          <button type="button" className="kp-link" onClick={() => void take("name")}>
            {copied === "name" ? words.kernel("已复制") : t("复制")}
          </button>
        </li>
        <li>
          <span>{t("密码")}</span>
          <em>{t("粘贴刚才复制的密钥")}</em>
        </li>
      </ol>
      {said ? <p className="id-warn">{said}</p> : null}
    </div>
  );
}

/** The picture made for the person, and its object URL for the page, while it is shown. */
function useSheet(person: Person, recoveryKey: string, tools: SheetTools): { readonly blob?: Blob; readonly url?: string } {
  const [made, setMade] = useState<{ readonly blob?: Blob; readonly url?: string }>({});
  const personRef = useRef(person);
  personRef.current = person;
  const { did, handle, name } = person;
  useEffect(() => {
    let gone = false;
    let url: string | undefined;
    tools.make({ ...personRef.current, did, handle, name }, recoveryKey).then(
      (blob) => {
        if (gone) return;
        url = URL.createObjectURL(blob);
        setMade({ blob, url });
      },
      () => undefined,
    );
    return () => {
      gone = true;
      // Let go a while later: a download the link began reads from it after the page moved on.
      const made = url;
      if (made) setTimeout(() => URL.revokeObjectURL(made), 60_000);
    };
  }, [tools, did, handle, name, recoveryKey]);
  return made;
}

export interface SheetSaveProps {
  readonly person: Person;
  readonly recoveryKey: string;
  readonly tools: SheetTools;
  /** After it was handed to the share sheet or its download began. */
  readonly onSaved?: () => void;
  /** The button drawn as the page's main one. */
  readonly primary?: boolean;
  /** Without the picture above the button (设置 shows only the button). */
  readonly bare?: boolean;
  readonly t: T;
}

/**
 * 恢复单图片: the picture as it will be kept, and 保存图片: a link that downloads it, or, on a phone, the system's share
 * sheet (存储图像). Drawn as a link, so the page makes no element by hand.
 */
export function SheetSave({ person, recoveryKey, tools, onSaved, primary, bare, t }: SheetSaveProps): ReactNode {
  const { blob, url } = useSheet(person, recoveryKey, tools);
  const name = tools.fileName(person);
  const press = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!blob) {
      event.preventDefault();
      return;
    }
    if (!tools.canShare(blob, name)) {
      onSaved?.();
      return;
    }
    event.preventDefault();
    tools.share(blob, name).then(
      () => onSaved?.(),
      () => undefined,
    );
  };
  return (
    <>
      {bare ? null : <div className="kp-sheet">{url ? <img src={url} alt={t("恢复单")} /> : <span className="kp-sheet-wait" />}</div>}
      <a
        className={primary ? "kp-btn primary kp-save" : "kp-btn kp-save"}
        href={url ?? "#"}
        download={name}
        onClick={press}
        aria-disabled={!url}
      >
        {t("保存图片")}
      </a>
      {bare ? null : <p className="kp-hint">{t("如果无法直接下载，也可长按上方图片保存到相册。")}</p>}
    </>
  );
}

export interface ProveProps {
  readonly person: Person;
  readonly way: Way;
  readonly onWay: (way: Way) => void;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  readonly paste?: () => Promise<string | undefined>;
  readonly tools: SheetTools;
  /** It is the key: the step after. */
  readonly onProved: () => void;
  readonly words: Words;
  readonly t: T;
  /** Under the button: a way back to keep it again, when there is one. */
  readonly children?: ReactNode;
}

/** 确认存好了: the key from where it was kept, filled back from the password manager or read from the picture. */
export function Prove({ person, way, onWay, confirm, tools, onProved, words, t, children }: ProveProps): ReactNode {
  const field = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const savedName = username(person);
  const check = async (typed: string): Promise<void> => {
    setBusy(true);
    const result = await confirm(typed);
    setBusy(false);
    if (result === "saved") {
      if (field.current) field.current.value = "";
      return onProved();
    }
    const old = OLD_KEY.test(typed.replace(/\s+/g, ""));
    setSaid(
      result === "empty"
        ? words.kernel("请填入恢复密钥")
        : old
          ? t("这是原来的恢复密钥，已经不再使用。请用新的那一把（p256 开头）。")
          : words.kernel(NO_MATCH),
    );
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void check(field.current?.value ?? "");
  };
  const chosen = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (!picked) return;
    setSaid("");
    setBusy(true);
    const text = await tools.read(picked).catch(() => undefined);
    setBusy(false);
    const sheet = text === undefined ? undefined : readSheet(text);
    if (!sheet) return setSaid(t("这张图里没有找到恢复单的二维码。"));
    if (sheet.did !== person.did) return setSaid(t("这张恢复单是另一个身份的。"));
    await check(sheet.key);
  };
  return (
    <form className="kp-prove" onSubmit={submit}>
      <Ways way={way} onWay={onWay} t={t} />
      {way === "manager" ? (
        <>
          {/* What a password manager matches the key by: the username it was filed under. */}
          <input type="text" name="username" autoComplete="username" value={savedName} readOnly hidden />
          <div className="kp-field">
            <input
              ref={field}
              type="password"
              name="password"
              autoComplete="current-password"
              placeholder={t("点这里，从密码管理器填入")}
              aria-label={words.kernel("恢复密钥")}
              spellCheck={false}
              autoCapitalize="off"
            />
          </div>
          <p className="kp-hint">{t("从密码管理器里选「{name}」那一条填入。", { name: savedName })}</p>
        </>
      ) : (
        <label className="kp-pick">
          {SCAN}
          <b>{t("选择恢复单图片")}</b>
          <span>{t("从相册或文件里选，二维码只在本机读取")}</span>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void chosen(e)} />
        </label>
      )}
      <p className="id-warn" aria-live="polite">
        {said}
      </p>
      <div className="kp-foot">
        {way === "manager" ? (
          <button className="kp-btn primary" type="submit" disabled={busy}>
            {words.kernel("确认")}
          </button>
        ) : null}
        {children}
      </div>
    </form>
  );
}
