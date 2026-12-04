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
    <fieldset className="kp-ways" aria-label={t("How to save it")}>
      <button type="button" aria-pressed={way === "manager"} className="kp-way" onClick={() => onWay("manager")}>
        {VAULT}
        {t("Password manager")}
      </button>
      <button type="button" aria-pressed={way === "sheet"} className="kp-way" onClick={() => onWay("sheet")}>
        {PICTURE}
        {t("Recovery sheet image")}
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

interface ManagerProps {
  readonly person: Person;
  readonly recoveryKey: string;
  readonly site: string;
  readonly copy: (text: string) => Promise<boolean>;
  readonly onCopied?: () => void;
  readonly words: Words;
  readonly t: T;
}

/** 密码管理器: the key, 复制密钥, and the three things to fill in. */
export function Manager({ person, recoveryKey, site, copy, onCopied, words, t }: ManagerProps): ReactNode {
  const [copied, setCopied] = useState<"key" | "name" | "">("");
  const [said, setSaid] = useState("");
  const take = async (what: "key" | "name"): Promise<void> => {
    setCopied(what);
    setSaid("");
    if (what === "key") onCopied?.();
    if (!(await copy(what === "key" ? recoveryKey : username(person)))) {
      setCopied("");
      setSaid(t("Couldn’t copy. Select the key and copy it yourself."));
    }
  };
  return (
    <div className="kp-manager">
      <div className="kp-card">
        <KeyText text={recoveryKey} />
        <button type="button" className={copied === "key" ? "kp-copy done" : "kp-copy"} onClick={() => void take("key")}>
          {copied === "key" ? words.kernel("Copied") : t("Copy Key")}
        </button>
      </div>
      <p className="kp-hint">{t("Open the Passwords app or your password manager and add a new website password:")}</p>
      <ol className="kp-fill">
        <li>
          <span>{t("Website")}</span>
          <code>{site}</code>
        </li>
        <li>
          <span>{t("Username")}</span>
          <code>{username(person)}</code>
          <button type="button" className="kp-link" onClick={() => void take("name")}>
            {copied === "name" ? words.kernel("Copied") : t("Copy")}
          </button>
        </li>
        <li>
          <span>{t("Password")}</span>
          <em>{t("Paste the key you just copied")}</em>
        </li>
      </ol>
      {said ? <p className="id-warn">{said}</p> : null}
    </div>
  );
}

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
      const made = url;
      if (made) setTimeout(() => URL.revokeObjectURL(made), 60_000);
    };
  }, [tools, did, handle, name, recoveryKey]);
  return made;
}

interface SheetSaveProps {
  readonly person: Person;
  readonly recoveryKey: string;
  readonly tools: SheetTools;
  readonly onSaved?: () => void;
  readonly primary?: boolean;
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
      {bare ? null : (
        <div className="kp-sheet">{url ? <img src={url} alt={t("Recovery sheet")} /> : <span className="kp-sheet-wait" />}</div>
      )}
      <a
        className={primary ? "kp-btn primary kp-save" : "kp-btn kp-save"}
        href={url ?? "#"}
        download={name}
        onClick={press}
        aria-disabled={!url}
      >
        {t("Save Image")}
      </a>
      {bare ? null : <p className="kp-hint">{t("If the download doesn’t start, touch and hold the image above to save it to Photos.")}</p>}
    </>
  );
}

interface ProveProps {
  readonly person: Person;
  readonly way: Way;
  readonly onWay: (way: Way) => void;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  readonly paste?: () => Promise<string | undefined>;
  readonly tools: SheetTools;
  readonly onProved: () => void;
  readonly words: Words;
  readonly t: T;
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
        ? words.kernel("Enter your recovery key.")
        : old
          ? t("That’s your old recovery key, which is no longer used. Use the new one, which starts with p256.")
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
    if (!sheet) return setSaid(t("Couldn’t find a recovery sheet QR code in this image."));
    if (sheet.did !== person.did) return setSaid(t("This recovery sheet belongs to another identity."));
    await check(sheet.key);
  };
  return (
    <form className="kp-prove" onSubmit={submit}>
      <Ways way={way} onWay={onWay} t={t} />
      {way === "manager" ? (
        <>
          {}
          <input type="text" name="username" autoComplete="username" value={savedName} readOnly hidden />
          <div className="kp-field">
            <input
              ref={field}
              type="password"
              name="password"
              autoComplete="current-password"
              placeholder={t("Select here to fill it in from your password manager")}
              aria-label={words.kernel("Recovery key")}
              spellCheck={false}
              autoCapitalize="off"
            />
          </div>
          <p className="kp-hint">{t("Choose the “{name}” entry in your password manager.", { name: savedName })}</p>
        </>
      ) : (
        <label className="kp-pick">
          {SCAN}
          <b>{t("Choose Recovery Sheet Image")}</b>
          <span>{t("From your photos or files. The QR code is read only on this device.")}</span>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void chosen(e)} />
        </label>
      )}
      <p className="id-warn" aria-live="polite">
        {said}
      </p>
      <div className="kp-foot">
        {way === "manager" ? (
          <button className="kp-btn primary" type="submit" disabled={busy}>
            {words.kernel("Confirm")}
          </button>
        ) : null}
        {children}
      </div>
    </form>
  );
}
