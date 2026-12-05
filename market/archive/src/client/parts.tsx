import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import {
  type ClipboardEvent,
  createElement,
  type FocusEvent,
  type FormEvent,
  type ImgHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ArcHere } from "../model.ts";
import type { ArchiveProps, T } from "./face.ts";

function Contents({ children }: { readonly children: ReactNode }): ReactNode {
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
const LockIcon = (): ReactNode => (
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

/**
 * A block's picture by its CID; `fallback` (nothing unless given) while the device has no address for it, and when
 * its bytes cannot be drawn. A picture whose file neither this device nor the city's host has (one V0.2 did not keep)
 * never gets an address. Until `near`, the file is not asked for at all and `fallback` shows.
 */
export function Pic({
  useFile,
  b,
  fallback = null,
  near = true,
  ...rest
}: {
  readonly useFile: ArchiveProps["useFile"];
  readonly b: { readonly pic: string; readonly picType: string };
  readonly fallback?: ReactNode;
  readonly near?: boolean;
} & Omit<ImgHTMLAttributes<HTMLImageElement>, "onError">): ReactNode {
  const url = useFile(near ? b.pic : "", b.picType || "application/octet-stream");
  const [bad, setBad] = useState("");
  if (!b.pic || url === undefined || url === "" || url === bad) return fallback;
  // biome-ignore lint/a11y/useAltText: the caller gives alt with the other attributes
  return <img {...rest} src={url} onError={() => setBad(url)} />;
}

/** When, a little while ago; someone's clock a little ahead does not say 「几分钟后」. */
export const ago = (at: number): string => fmt.ago(Math.min(at, Date.now()));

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
  className,
}: {
  readonly items: readonly (readonly [K, string])[];
  readonly on: K;
  readonly pick: (k: K) => void;
  readonly label: string;
  readonly className?: string;
}): ReactNode {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a segmented control, as 活动's; a fieldset would bring its own frame
    <div className={className ? `ar-seg ${className}` : "ar-seg"} role="group" aria-label={label}>
      {items.map(([k, n]) => (
        <button type="button" key={k} className={k === on ? "on" : ""} aria-pressed={k === on} onClick={() => pick(k)}>
          {n}
        </button>
      ))}
    </div>
  );
}

/** The mark on what is not public. */
export function Mine({ t }: { readonly t: T }): ReactNode {
  return (
    <span className="ar-mine" title={t("Private")}>
      <LockIcon />
      <span className="sr">{t("Private")}</span>
    </span>
  );
}

const wordsOf = (n: HTMLElement | null): string => (n?.textContent ?? "").replace(/\u00a0/g, " ").trim();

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
    const state = m.current;
    return () => {
      if (!state.timer) return;
      clearTimeout(state.timer);
      state.timer = 0;
      const v = wordsOf(n);
      if (v !== "" && v !== state.saved && !state.saving) void save.current(v).catch(() => undefined);
    };
  }, []);
  useLayoutEffect(() => {
    const n = ref.current;
    if (n && document.activeElement !== n && m.current.saved !== value) {
      n.textContent = value;
      m.current.saved = value;
    }
  }, [value]);
  const text = (): string => wordsOf(ref.current);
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
  const commit = async (): Promise<void> => {
    clearTimeout(m.current.timer);
    m.current.timer = 0;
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
    flag(ok ? t("Saved") : typeof r === "string" ? r : t("Couldn’t save."), !ok);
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

interface Unsaid {
  readonly text: string;
  readonly keep: (text: string) => void;
}

/**
 * A line to say something in: Enter sends it; a refusal shows on it for a moment. With `unsaid`, what was typed and not
 * sent is there again when the line is drawn afresh (the block page moved between the layer and a page of its own).
 */
export function Say({
  onSay,
  unsaid,
  t,
}: {
  readonly onSay: (text: string) => Promise<boolean | string>;
  readonly unsaid?: Unsaid;
  readonly t: T;
}): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null);
  const first = useRef(unsaid?.text ?? "");
  useLayoutEffect(() => {
    const n = ref.current;
    if (!n || n.isContentEditable) return;
    if (first.current !== "") n.textContent = first.current;
    n.contentEditable = "plaintext-only";
    if (!n.isContentEditable) n.contentEditable = "true";
  }, []);
  const onKeyDown = async (e: KeyboardEvent<HTMLDivElement>): Promise<void> => {
    e.stopPropagation();
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    const n = e.currentTarget;
    const r = await onSay((n.textContent ?? "").trim());
    if (r === true) {
      n.textContent = "";
      unsaid?.keep("");
    } else {
      n.dataset.flag = r || t("Couldn’t submit.");
      n.classList.add("bad");
      setTimeout(() => {
        delete n.dataset.flag;
        n.classList.remove("bad");
      }, 1800);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it is made editable as it is drawn (contentEditable), a text box Enter sends
    <div
      ref={ref}
      className="ar-say"
      data-say=""
      data-ph={t("Write a comment and press Enter")}
      onKeyDown={(e) => void onKeyDown(e)}
      onInput={(e) => unsaid?.keep(e.currentTarget.textContent ?? "")}
    />
  );
}
