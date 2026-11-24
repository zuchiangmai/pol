// The small parts 档案馆's pages are made of: its icons, the fields edited in
// place and the line to say something in, a row of facts, the marks on a
// block (private), a picture by its CID, the city's mark.
// Each is given props and nothing else.

import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import {
  type ClipboardEvent,
  createElement,
  type FocusEvent,
  type FormEvent,
  Fragment,
  type ImgHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import type { ArcHere } from "../model.ts";
import type { ArchiveProps, T } from "./face.ts";
import { wall } from "./lib/ev.ts";

/** What wraps an SVG so that it takes no room of its own (as V0.2's Raw did): the SVG still gets .sigil and the like. */
export function Contents({ children }: { readonly children: ReactNode }): ReactNode {
  return <span style={{ display: "contents" }}>{children}</span>;
}

export const ArrowIcon = (): ReactNode => (
  <Contents>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  </Contents>
);
export const LinkIcon = (): ReactNode => (
  <Contents>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M6.5 9.5l3-3M7.2 4.8l1.1-1.1a2.6 2.6 0 0 1 3.7 3.7l-1.1 1.1M8.8 11.2l-1.1 1.1a2.6 2.6 0 0 1-3.7-3.7l1.1-1.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  </Contents>
);
export const LockIcon = (): ReactNode => (
  <Contents>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  </Contents>
);
export const PlusIcon = (): ReactNode => (
  <Contents>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  </Contents>
);

/** The city's mark: its sigil (pol's cities carry no logo). */
export const CityMark = ({ c, size }: { readonly c: ArcHere; readonly size: number }): ReactNode => (
  <Contents>
    <Sigil value={c.id} size={size} />
  </Contents>
);

/** A person's sigil, wrapped as V0.2 drew it. */
export const PersonMark = ({ did, size }: { readonly did: string; readonly size: number }): ReactNode => (
  <Contents>
    <Sigil value={did} size={size} />
  </Contents>
);

/** A block's picture by its CID; nothing until the device has an address for it. */
export function Pic({
  useFile,
  b,
  ...rest
}: {
  readonly useFile: ArchiveProps["useFile"];
  readonly b: { readonly pic: string; readonly picType: string };
} & ImgHTMLAttributes<HTMLImageElement>): ReactNode {
  const url = useFile(b.pic, b.picType || "application/octet-stream");
  if (!b.pic || url === undefined || url === "") return null;
  // biome-ignore lint/a11y/useAltText: the caller gives alt with the other attributes
  return <img {...rest} src={url} />;
}

/** When, a little while ago; someone's clock a little ahead does not say 「几分钟后」. */
export const ago = (at: number): string => fmt.ago(Math.min(at, Date.now()));

/** A sentence with its number in bold: the number found in the sentence as laid out, put in <b>. */
export function Bold({ text, n }: { readonly text: string; readonly n: number }): ReactNode {
  const x = [fmt.number(n), String(n)].find((v) => text.includes(v));
  if (!x) return text;
  const i = text.indexOf(x);
  return (
    <>
      {text.slice(0, i)}
      <b>{x}</b>
      {text.slice(i + x.length)}
    </>
  );
}

/** A few facts in a row, a dot between them. The dot goes with the fact after it: a wrapped line does not end with one. */
export function Meta({ items }: { readonly items: readonly ReactNode[] }): ReactNode {
  const shown = items.filter((x) => x !== null && x !== false && x !== undefined && x !== "").map((x, pos) => ({ pos, x }));
  return shown.map((item) => (
    <span key={item.pos} className="ar-mi">
      {item.pos ? (
        <span className="ar-dot-sep" aria-hidden="true">
          ·
        </span>
      ) : null}
      {item.x}
    </span>
  ));
}

/** Facts, each with its name. */
export function Kv({ rows }: { readonly rows: readonly (readonly [string, ReactNode] | null)[] }): ReactNode {
  return (
    <dl className="ar-kv">
      {rows
        .filter((r): r is readonly [string, ReactNode] => r !== null)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

/** One of a few, as 活动's 即将 / 过去 / 月历. */
export function Seg<K extends string>({
  items,
  on,
  pick,
  label,
}: {
  readonly items: readonly (readonly [K, string])[];
  readonly on: K;
  readonly pick: (k: K) => void;
  readonly label: string;
}): ReactNode {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a segmented control, as 活动's; a fieldset would bring its own frame
    <div className="ar-seg" role="group" aria-label={label}>
      {items.map(([k, n]) => (
        <button type="button" key={k} className={k === on ? "on" : ""} aria-pressed={k === on} onClick={() => pick(k)}>
          {n}
        </button>
      ))}
    </div>
  );
}

/** A page's head: the way up a line of links, its title, a line of facts, what it is about, and what can be done here. */
export function Head({
  up,
  title,
  date,
  meta,
  about,
  children,
}: {
  readonly up?: readonly { readonly href: string; readonly label: string }[];
  readonly title: ReactNode;
  readonly date?: ReactNode;
  readonly meta?: ReactNode;
  readonly about?: ReactNode;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <header className="ar-head">
      <div className="ar-head-main">
        {up?.length ? (
          <nav className="ar-up">
            {up.map((u, i) => (
              <Fragment key={u.href}>
                {i ? <span aria-hidden="true">/</span> : null}
                <a href={u.href}>{u.label}</a>
              </Fragment>
            ))}
          </nav>
        ) : null}
        <div className="ar-title-row">
          {date}
          <h2 className="ar-title">{title}</h2>
        </div>
        {meta ? <div className="ar-meta">{meta}</div> : null}
        {about}
      </div>
      {children ? <div className="ar-act">{children}</div> : null}
    </header>
  );
}

/** The mark on what is not public. */
export function Mine({ t }: { readonly t: T }): ReactNode {
  return (
    <span className="ar-mine" title={t("不公开")}>
      <LockIcon />
      <span className="sr">{t("不公开")}</span>
    </span>
  );
}

/** An event's date on its page: a strip with the month, the day below; in the event's own zone. */
export function DateTile({ e }: { readonly e: { readonly start: number; readonly tz: string } }): ReactNode {
  const w = wall(e.start, e.tz);
  const day = Date.UTC(w.y, w.mo - 1, w.d);
  const f = (o: Intl.DateTimeFormatOptions): string => fmt.dateTime(day, { ...o, timeZone: "UTC" });
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the tile says its whole date where its two parts are read apart
    <span className="ar-datetile" aria-label={f({ month: "long", day: "numeric" })}>
      <span>{f({ month: "short" })}</span>
      <b>{w.d}</b>
    </span>
  );
}

/** What saving a field answers: true when kept, a sentence when not. */
type Saved = Promise<boolean | string | undefined>;

/**
 * A field edited in place (V0.2's Editable): a pause in typing, Enter (one line) or leaving it saves; what came back
 * shows for a moment. The text is set from `value` when it changes elsewhere and the field is not being typed in.
 */
export function Editable({
  as: Tag = "span",
  value,
  onSave,
  ph = "",
  max = 0,
  multi = false,
  className,
  t,
  ...rest
}: {
  readonly as?: "span" | "p" | "div" | "h2";
  readonly value: string;
  readonly onSave: (v: string) => Saved;
  readonly ph?: string;
  readonly max?: number;
  readonly multi?: boolean;
  readonly className?: string;
  readonly t: T;
  readonly "data-edit"?: string;
  readonly lang?: string;
}): ReactNode {
  const ref = useRef<HTMLElement | null>(null);
  const m = useRef({
    saved: value,
    saving: false,
    again: false,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
    flag: 0 as ReturnType<typeof setTimeout> | 0,
  });
  const save = useRef(onSave);
  save.current = onSave;
  const initValue = useRef(value);
  useLayoutEffect(() => {
    const n = ref.current;
    if (!n) return;
    n.textContent = initValue.current;
    m.current.saved = initValue.current;
    n.contentEditable = "plaintext-only";
    if (!n.isContentEditable) n.contentEditable = "true";
    n.spellcheck = false;
  }, []);
  useLayoutEffect(() => {
    const n = ref.current;
    if (n && document.activeElement !== n && m.current.saved !== value) {
      n.textContent = value;
      m.current.saved = value;
    }
  }, [value]);
  const text = (): string => (ref.current?.textContent ?? "").replace(/ /g, " ").trim();
  const flag = (said: string, bad: boolean): void => {
    const n = ref.current;
    if (!n) return;
    n.dataset.flag = said;
    n.classList.toggle("bad", bad);
    clearTimeout(m.current.flag);
    m.current.flag = setTimeout(() => {
      delete n.dataset.flag;
    }, 1400);
  };
  /* One save for each value: the pause and leaving the field both commit; a commit while a save is on its way only
     notes that it came, and runs once the save is done if the text is no longer the one just saved or tried. */
  const commit = async (): Promise<void> => {
    clearTimeout(m.current.timer);
    const n = ref.current;
    if (!n?.isConnected) return;
    if (m.current.saving) {
      m.current.again = true;
      return;
    }
    const v = text();
    if (!v) n.textContent = "";
    if (v === m.current.saved) return;
    m.current.saving = true;
    let r: boolean | string | undefined;
    try {
      r = await save.current(v);
    } catch (e) {
      r = e instanceof Error ? e.message : false;
    } finally {
      m.current.saving = false;
    }
    const ok = r !== false && typeof r !== "string";
    if (ok) m.current.saved = v;
    flag(ok ? t("已保存") : typeof r === "string" ? r : t("保存失败"), !ok);
    if (m.current.again) {
      m.current.again = false;
      if (n.isConnected && text() !== v) void commit();
    }
  };
  const onInput = (e: FormEvent<HTMLElement>): void => {
    const n = e.currentTarget;
    if (max && (n.textContent ?? "").length > max) {
      n.textContent = (n.textContent ?? "").slice(0, max);
      const sel = getSelection();
      sel?.selectAllChildren(n);
      sel?.collapseToEnd();
    }
    clearTimeout(m.current.timer);
    m.current.timer = setTimeout(() => void commit(), 700);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Enter" && !multi) {
      e.preventDefault();
      e.currentTarget.blur();
    }
    e.stopPropagation();
  };
  const onPaste = (e: ClipboardEvent<HTMLElement>): void => {
    e.preventDefault();
    const got = e.clipboardData.getData("text/plain") || "";
    document.execCommand("insertText", false, multi ? got : got.replace(/\s*\n\s*/g, " "));
  };
  const onBlur = (_e: FocusEvent<HTMLElement>): void => void commit();
  const attrs = {
    className,
    "data-edit": "v",
    "data-ph": ph,
    ...(max ? { "data-max": max } : {}),
    ...(multi ? { "data-multi": "" } : {}),
    ...rest,
  };
  return createElement(Tag, { ref, ...attrs, onInput, onKeyDown, onPaste, onBlur });
}

/** A line to say something in: Enter sends it; a refusal shows on it for a moment. */
export function Say({ onSay, t }: { readonly onSay: (text: string) => Promise<boolean | string>; readonly t: T }): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const n = ref.current;
    if (!n || n.isContentEditable) return;
    n.contentEditable = "plaintext-only";
    if (!n.isContentEditable) n.contentEditable = "true";
  }, []);
  const onKeyDown = async (e: KeyboardEvent<HTMLDivElement>): Promise<void> => {
    e.stopPropagation();
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    const n = e.currentTarget;
    const r = await onSay((n.textContent ?? "").trim());
    if (r === true) n.textContent = "";
    else {
      n.dataset.flag = r || t("提交失败");
      n.classList.add("bad");
      setTimeout(() => {
        delete n.dataset.flag;
        n.classList.remove("bad");
      }, 1800);
    }
  };
  // biome-ignore lint/a11y/noStaticElementInteractions: it is made editable as it is drawn (contentEditable), a text box Enter sends
  return <div ref={ref} className="ar-say" data-say="" data-ph={t("输入内容，按回车发送")} onKeyDown={(e) => void onKeyDown(e)} />;
}
