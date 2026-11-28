/* 护照: a booklet turned sideways, a page at a time. The cover, the holder, a page for each city, a blank
   page for the next one. A ribbon lies at "now": opened, the booklet falls open there; the pages before it are
   cities the person has left, kept as they were with their dates, on older paper. Each page has one button: 出示
   where they live, 入城 on an invitation. On a wide screen it lies open and grows with the window: the holder's
   page inside the cover, two pages side by side, the ribbon in the spine, an arrow at each side, and under it the
   pages' names. The leaves are drawn here; how they turn is book.ts, behind the booklet's own box (a ref).

   Every component here is given props and nothing else: the booklet as a hook (useBooklet), the page it is asked
   to turn to (useWanted), the model's actions, what the plugin reaches of the browser (measure, arrows, sideways,
   calm, lens: index.ts), and `t` for pol's passport words; V0.2's passport sentences are said in its domain. */

import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Booklet, Met, PassportModel, VisaPage, Wanted } from "../model.ts";
import { type Book, createBook } from "./book.ts";
import "@pol/ui-kit/kiln.css";
import "./passport.css";
import { CodeSheet, Contents, MetSheet, type PassportWords, ScanSheet } from "./sheets.tsx";

const DAY = 86_400_000;
/** From this width the booklet lies open, two pages side by side. */
const WIDE = 760;

/** What the plugin reaches of the browser for the booklet (index.ts): each returns the way to stop. */
export interface PassportBrowser {
  /** Tells `fit` how wide `box` is and how high the window, now and whenever either changes. */
  readonly measure: (box: HTMLElement, fit: (width: number, height: number) => void) => () => void;
  /** An arrow key pressed anywhere on the page, but in a field being typed in: which, and where the focus was. */
  readonly arrows: (turn: (key: "ArrowLeft" | "ArrowRight", from: Element | null) => void) => () => void;
  /** A wheel turned over `row` moves it sideways when it does not fit. */
  readonly sideways: (row: HTMLElement) => () => void;
  /** Whether the person asked for less motion. */
  readonly calm: () => boolean;
  /** Whether the page runs inside an in-app WebView (such as WeChat) whose storage is isolated from the system browser. */
  readonly embedded?: () => boolean;
  /** The camera's viewfinder in `box`, opened as V0.2's opens it: a code seen is handed to `onCode`. */
  readonly lens: (box: HTMLElement, onCode: (code: string) => void) => () => void;
}

/** What 护照's registration hands its page (index.ts): the booklet, the page it is asked to turn to, the actions, the browser. */
export interface PassportFace extends PassportBrowser {
  readonly hooks: { readonly booklet: Source<Booklet>; readonly wanted: Source<Wanted | null> };
  readonly words: PassportWords;
  readonly code: PassportModel["code"];
  readonly claim: PassportModel["claim"];
  readonly ask: PassportModel["ask"];
  readonly take: PassportModel["take"];
  readonly turned: PassportModel["turned"];
  /** Hands a scanned device-login code to 连接新设备 (/give). */
  readonly giveCode?: (code: string) => boolean;
}

export type PassportProps = MainProps<PassportFace, "pol-passport">;
type T = PassportProps["t"];

const SCAN = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10" />
  </svg>
);
const QR = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5z" />
  </svg>
);

interface PageEntry {
  readonly key: string;
  readonly node: ReactNode;
  /** What the page is called under the open booklet; empty for a page that is not listed there (the blank one). */
  readonly name: string;
  /** A city the person has left. */
  readonly old: boolean;
  /** Something on this page waits for the person: an invitation. */
  readonly alert: boolean;
}

interface Leaf {
  readonly key: string;
  readonly front: ReactNode;
  /** On a wide screen a leaf's back is a page too; on a phone it is never seen lying flat. */
  readonly back: ReactNode | undefined;
}

/** A page's height over its width (passport.css: --pf-H). */
const RATIO = 1.4167;

/**
 * How wide a page is with the booklet lying open, which grows with the window: a page is as high as the window
 * leaves beside the header and the page names, between 380 and 660, and no wider than leaves room for the arrows
 * at the booklet's sides. (The view is no higher than 880: passport.css.)
 */
export function widePage(width: number, height: number): number {
  const high = Math.max(380, Math.min(660, Math.min(height, 880) - 240));
  return Math.floor(Math.min(high / RATIO, (width - 232) / 2));
}

/**
 * How many leaves are turned when page `p` is in view. Lying open, the holder (page 0) is on the inside of the
 * cover and each leaf after it carries two pages: pages 2n-2 and 2n-1 face each other with n leaves turned.
 */
const turnOf = (p: number, wide: boolean): number => (wide ? Math.floor(p / 2) + 1 : p + 1);
/** The page a reader looks at with `turned` leaves turned: lying open the right one, or the left when there is none. */
const pageAt = (pages: readonly PageEntry[], turned: number, wide: boolean): PageEntry | undefined =>
  turned === 0 ? undefined : wide ? (pages[2 * turned - 1] ?? pages[2 * turned - 2]) : pages[turned - 1];
/** A turn onward; from the closed cover the booklet opens where its ribbon lies. */
const turnOn = (b: Book, openAt: number): void => {
  if (b.turned() === 0) b.go(openAt, 60);
  else b.go(b.turned() + 1);
};

export function PassportPage({
  sub,
  useBooklet,
  useWanted,
  usePanelInfo,
  renderFactorySlot,
  go,
  words,
  code,
  claim,
  ask,
  take,
  turned,
  giveCode,
  measure,
  arrows,
  sideways,
  calm,
  embedded,
  lens,
  t,
}: PassportProps): ReactNode {
  const holder = useBooklet((b) => b.holder);
  const cities = useBooklet((b) => b.pages);
  const past = useBooklet((b) => b.now);
  const wanted = useWanted((w) => w);
  const inApp = embedded?.() === true;
  /** The booklet's own box: the sheets laid over it are put in it, so they take its colours. */
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const bookEl = useRef<HTMLDivElement>(null);
  const namesEl = useRef<HTMLElement>(null);
  const rowEl = useRef<HTMLDivElement>(null);
  /** The pair of names of the pages lying open. */
  const onEl = useRef<HTMLDivElement | null>(null);
  const book = useRef<Book | undefined>(undefined);
  /** How wide a page is with the booklet lying open; undefined on a phone, where it is one page at a time. */
  const [pageW, setPageW] = useState<number | undefined>(undefined);
  const wide = pageW !== undefined;
  const [at, setAt] = useState(0);
  /** The page names do not fit in their line: it fades at its ends. */
  const [over, setOver] = useState(false);
  const [shown, setShown] = useState<{ readonly city: string | undefined } | undefined>(undefined);
  const [met, setMet] = useState<Met | undefined>(undefined);
  const [scanning, setScanning] = useState(false);

  const guest = holder.did === undefined;
  const openScan = (): void => setScanning(true);
  /** A scanned or pasted code: an invitation is held and the booklet turns to it, a person's code opens 相遇. */
  const onCode = async (text: string): Promise<true | string> => {
    const took = await take(text);
    if (took.kind === "no") return took.why;
    if (took.kind === "login") return giveCode?.(took.code) ? true : words.os("此码无效");
    if (took.kind === "met") setMet(took.met);
    return true;
  };

  // The pages in order: the holder, the cities (those left first), a blank page.
  const pages: PageEntry[] = [
    {
      key: "me",
      name: t("持有人"),
      old: false,
      alert: false,
      node: guest ? (
        <Guest inApp={inApp} t={t} tPassport={words.passport} />
      ) : (
        <HolderPage
          did={holder.did}
          name={holder.name}
          visas={cities.filter((c) => c.kind === "resident").length}
          onShow={() => setShown({ city: undefined })}
          t={t}
          tPassport={words.passport}
        />
      ),
    },
  ];
  // The ribbon lies before the page at this index: the first that is not in the past.
  const ribbon = 1 + (guest ? 0 : past);
  for (const p of cities) {
    pages.push({
      key: p.city,
      name: p.name === "" ? p.city : p.name,
      old: p.kind === "past",
      alert: p.kind === "held",
      node: (
        <Visa
          p={p}
          no={pages.length + 1}
          guest={guest}
          inApp={inApp}
          claim={claim}
          ask={ask}
          onShow={() => setShown({ city: p.city })}
          t={t}
          tPassport={words.passport}
        />
      ),
    });
  }
  pages.push({
    key: "blank",
    name: "",
    old: false,
    alert: false,
    node: <Blank no={pages.length + 1} onScan={openScan} t={t} tPassport={words.passport} />,
  });

  const leaves: Leaf[] = [];
  if (wide) {
    // Lying open: the holder's page is pasted inside the cover, and each leaf after it carries two pages.
    leaves.push({ key: "cover", front: <Cover t={t} />, back: <div className="pf-face pf-ep">{pages[0]?.node}</div> });
    for (let i = 1; i < pages.length; i += 2) {
      const front = pages[i] as PageEntry;
      leaves.push({ key: front.key, front: front.node, back: pages[i + 1]?.node ?? <div className="pf-face pf-bk" /> });
    }
  } else {
    leaves.push({ key: "cover", front: <Cover t={t} />, back: undefined });
    for (const p of pages) leaves.push({ key: p.key, front: p.node, back: undefined });
  }
  // The last leaf is not turned on a phone, nor lying open when its back is no page. With a page on its back it
  // turns, and the inside of the back cover lies beside that page.
  const last = wide && pages.length % 2 === 1 ? leaves.length : leaves.length - 1;
  const now = turnOf(ribbon, wide);
  // It opens where the ribbon lies; with no city there yet, at the holder.
  const openAt = ribbon < pages.length - 1 ? now : 1;

  // The names under the open booklet: a group for each pair of facing pages that has a name to show.
  const spreads: { readonly turned: number; readonly pages: readonly PageEntry[] }[] = [];
  if (wide) {
    for (let n = 1; n <= last; n++) {
      const pair = [pages[2 * n - 2], pages[2 * n - 1]].filter((p): p is PageEntry => p !== undefined && p.name !== "");
      if (pair.length > 0) spreads.push({ turned: n, pages: pair });
    }
  }
  // The ribbon's mark stands before the first page that is not in the past, when there is a past to tell it from.
  const markAt = ribbon > 1 ? pages[ribbon]?.key : undefined;

  const openRef = useRef(openAt);
  openRef.current = openAt;
  const guestRef = useRef(guest);
  guestRef.current = guest;
  const pagesRef = useRef<readonly PageEntry[]>(pages);
  const wideRef = useRef(wide);
  wideRef.current = wide;
  /** The page in view, by its key: when the pages change order it stays in view. */
  const focus = useRef<string | undefined>(undefined);
  /** Something lies over the booklet: a code shown, a person met, the scan sheet. */
  const covered = useRef(false);
  covered.current = shown !== undefined || met !== undefined || scanning;
  /** The last ask to turn the booklet answered (Wanted's n). */
  const answered = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (!frame) return;
    return measure(frame, (width, height) => setPageW(width >= WIDE ? widePage(width, height) : undefined));
  }, [frame, measure]);

  // The booklet is made anew only when it changes between one page and two.
  useLayoutEffect(() => {
    const el = bookEl.current;
    if (!el) return;
    const open = (): void => {
      if (made.turned() === 0) made.go(openRef.current, 60);
    };
    const made = createBook(el, {
      wide,
      onTurn: (n) => {
        focus.current = pageAt(pagesRef.current, n, wideRef.current)?.key ?? focus.current;
        setAt(n);
      },
      onOpen: open,
    });
    book.current = made;
    // On a narrow screen a guest starts directly on the inner page (the held invitation or 欢迎), never on the closed cover.
    if (!wide && guestRef.current) {
      made.set(openRef.current);
      return () => {
        made.destroy();
        book.current = undefined;
      };
    }
    // Otherwise it opens by itself a moment after it is drawn, as a booklet falls open at its ribbon.
    const timer = setTimeout(open, 420);
    return () => {
      clearTimeout(timer);
      made.destroy();
      book.current = undefined;
    };
  }, [wide]);

  const order = pages.map((p) => p.key).join("\n");
  const drawn = useRef(order);
  // After every draw: the leaves were drawn again, so the booklet reads them; the page in view stays in view.
  useLayoutEffect(() => {
    const b = book.current;
    if (!b) return;
    b.sync();
    if (drawn.current !== order) {
      drawn.current = order;
      const i = focus.current === undefined ? -1 : pages.findIndex((p) => p.key === focus.current);
      if (i >= 0 && b.turned() > 0 && turnOf(i, wide) !== b.turned()) b.set(turnOf(i, wide));
    }
    pagesRef.current = pages;
    // An invitation was just taken: the booklet turns to its city once its page is there, and says it did.
    if (wanted !== null && answered.current !== wanted.n) {
      const i = pages.findIndex((p) => p.key === wanted.city);
      if (i >= 0) {
        answered.current = wanted.n;
        if (!wide && guest) b.set(turnOf(i, wide));
        else b.go(turnOf(i, wide), 60);
        void turned(wanted.n);
      }
    }
  });

  const names = spreads.map((s) => s.pages.map((p) => p.name).join("\t")).join("\n");
  const moved = useRef(false);
  // The names are one line. The open pair is kept in its middle, and the line fades at its ends when it does not fit.
  // Measured again when the names, the open pair or the booklet's size change.
  useLayoutEffect(() => {
    void names;
    void at;
    void pageW;
    const el = namesEl.current;
    const row = rowEl.current;
    if (!el || !row) return;
    setOver(row.offsetWidth > el.clientWidth);
    const on = onEl.current;
    if (!on || typeof el.scrollTo !== "function") return;
    // The first time it is put there with no sliding.
    el.scrollTo({ left: on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2, behavior: moved.current && !calm() ? "smooth" : "auto" });
    moved.current = true;
  }, [names, at, pageW, calm]);

  // Lying open: a wheel over the names moves them sideways, and the arrow keys turn the pages wherever the focus
  // is, but in a field being typed in or under something that lies over the booklet.
  useEffect(() => {
    const el = namesEl.current;
    if (!wide || !el) return;
    return sideways(el);
  }, [wide, sideways]);
  useEffect(() => {
    if (!wide) return;
    return arrows((key, from) => {
      const b = book.current;
      // The booklet hears its own keys (book.ts).
      if (!b || covered.current || (from !== null && bookEl.current?.contains(from))) return;
      if (key === "ArrowRight") turnOn(b, openRef.current);
      else b.go(b.turned() - 1);
    });
  }, [wide, arrows]);

  const shownCity = shown?.city === undefined ? undefined : cities.find((c) => c.city === shown.city);
  const panelPath = usePanelInfo((info) => info.path);
  const panelFrom = usePanelInfo((info) => info.from);
  const isSubPage = sub !== "" || panelPath.startsWith("/passport/");
  const passportTitle = words.passport("护照");
  const scanAction = (
    <button type="button" className="pf-ic" aria-label={words.passport("扫码")} onClick={openScan}>
      {SCAN}
    </button>
  );
  const plainPicture = (
    <span className="dot app" style={{ "--c": "#2e6fa6", "--l": "#eaf3fb" } as CSSProperties} title={passportTitle}>
      <Icon name="p-passport" />
    </span>
  );
  const plain = (
    <PageBar
      title={passportTitle}
      picture={plainPicture}
      named={false}
      back={{
        label: isSubPage || panelFrom !== undefined ? words.os("返回") : words.passport("返回桌面"),
        go: () => go(isSubPage ? "/passport" : "/"),
      }}
      actions={scanAction}
    />
  );
  const bar =
    renderFactorySlot(
      "city.bar",
      {
        title: passportTitle,
        picture: { app: { icon: "p-passport", color: "blue" } },
        named: false,
        ...(isSubPage ? { goBack: panelFrom !== undefined ? true : () => go("/passport") } : {}),
        actions: scanAction,
      },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  return (
    <div className={`ppf${wide ? " pf-wide" : ""}`} ref={setFrame} style={wide ? ({ "--pf-W": `${pageW}px` } as CSSProperties) : undefined}>
      {bar}
      {line}
      <div className="pf-mid">
        {wide ? (
          <button
            type="button"
            className="pf-nav"
            aria-label={t("上一页")}
            disabled={at <= 0}
            onClick={() => book.current?.go(book.current.turned() - 1)}
            onPointerEnter={() => book.current?.peek(-1, true)}
            onPointerLeave={() => book.current?.peek(-1, false)}
          >
            <Chevron />
          </button>
        ) : null}
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the booklet takes the arrow keys */}
        {/* biome-ignore lint/a11y/useSemanticElements: a booklet of leaves, not a form's fieldset */}
        <div className="pf-book" ref={bookEl} tabIndex={0} role="group" aria-label={t("护照，左右翻页")} data-last={last}>
          {wide ? <i className="pf-ground" /> : null}
          <div className="pf-board">{wide ? <i className="pf-emb" /> : null}</div>
          {leaves.map((leaf, i) => (
            <div className={i === 0 ? "pf-leaf pf-cvl" : "pf-leaf"} key={leaf.key}>
              <div className="pf-flat pf-ff">
                {leaf.front}
                <i className="pf-cast" />
              </div>
              {leaf.back === undefined ? null : (
                <div className="pf-flat pf-fb">
                  {leaf.back}
                  <i className="pf-cast" />
                </div>
              )}
              <div className="pf-segs" />
            </div>
          ))}
          <button
            type="button"
            className={`pf-ribbon ${at === now ? "pf-here" : at < now ? "pf-ahead" : "pf-behind"}`}
            aria-label={t("回到现在")}
            onClick={() => book.current?.go(now, 60)}
          />
          <i className="pf-gutter" />
        </div>
        {wide ? (
          <button
            type="button"
            className="pf-nav pf-next"
            aria-label={t("下一页")}
            disabled={at >= last}
            onClick={() => {
              if (book.current) turnOn(book.current, openAt);
            }}
            onPointerEnter={() => book.current?.peek(1, true)}
            onPointerLeave={() => book.current?.peek(1, false)}
          >
            <Chevron />
          </button>
        ) : null}
      </div>
      {wide ? (
        <nav className={`pf-idx${spreads.length < 2 ? " pf-none" : ""}${over ? " pf-over" : ""}`} ref={namesEl}>
          <div className="pf-row" ref={rowEl}>
            {spreads.map((s) => [
              s.pages[0]?.key === markAt ? <i className="pf-rb" key={`ribbon ${s.turned}`} /> : null,
              <div
                className={s.turned === at ? "pf-pair pf-on" : "pf-pair"}
                key={s.turned}
                ref={
                  s.turned === at
                    ? (el) => {
                        onEl.current = el;
                      }
                    : undefined
                }
              >
                {s.pages.map((p, j) => [
                  j > 0 && p.key === markAt ? <i className="pf-rb" key="ribbon" /> : null,
                  <button
                    type="button"
                    className={`pf-nm${p.old ? " pf-old" : ""}${p.alert ? " pf-alert" : ""}`}
                    key={p.key}
                    onClick={() => book.current?.go(s.turned)}
                  >
                    {p.name}
                  </button>,
                ])}
              </div>,
            ])}
          </div>
        </nav>
      ) : (
        <nav className="pf-dots">
          {Array.from({ length: last }, (_, k) => {
            const n = k + 1;
            const cls = `pf-dot${n === at ? " pf-on" : ""}${n > 1 && n < now ? " pf-old" : ""}${pages[k]?.alert ? " pf-alert" : ""}`;
            return [
              n === now ? <i className="pf-rb" key="ribbon" /> : null,
              <button type="button" className={cls} key={n} onClick={() => book.current?.go(n)}>
                <i />
                <span className="pf-hidden">{t("第 {n} 页", { n })}</span>
              </button>,
            ];
          })}
        </nav>
      )}
      {shown && holder.did !== undefined ? (
        <CodeSheet
          code={code}
          did={holder.did}
          name={holder.name}
          city={shown.city}
          label={
            shownCity
              ? shownCity.coordinator
                ? words.passport("{city} · 协调者", { city: shownCity.name })
                : words.passport("{city} · 居民", { city: shownCity.name })
              : ""
          }
          frame={frame}
          onClose={() => setShown(undefined)}
          t={t}
          words={words}
        />
      ) : null}
      {met ? <MetSheet met={met} frame={frame} onClose={() => setMet(undefined)} t={t} words={words} /> : null}
      {scanning ? <ScanSheet lens={lens} onCode={onCode} onClose={() => setScanning(false)} words={words} /> : null}
    </div>
  );
}

function Cover({ t }: { readonly t: T }): ReactNode {
  return (
    <div className="pf-face pf-cv">
      <span className="pf-zu">ZUZALU</span>
      <i className="pf-emb" role="img" aria-label="Zuzalu" />
      <span className="pf-hint">{t("点一下翻开")}</span>
    </div>
  );
}

/** The two lines at the foot of the holder's page: only their look, set from the DID, the same each time. */
function Mrz({ did }: { readonly did: string }): ReactNode {
  const up = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "<");
  const id = up(did.replace(/^did:zu:/, ""));
  return (
    <p className="pf-mrz" aria-hidden="true">
      {`P<ZU<${id.slice(0, 39)}`.padEnd(44, "<")}
      <br />
      {`${id.slice(0, 24)}<<<`.padEnd(44, "<")}
    </p>
  );
}

function HolderPage({
  did,
  name,
  visas,
  onShow,
  t,
  tPassport,
}: {
  readonly did: string;
  readonly name: string;
  readonly visas: number;
  readonly onShow: () => void;
  readonly t: T;
  readonly tPassport: PassportWords["passport"];
}): ReactNode {
  return (
    <div className="pf-face pf-pg pf-me">
      <p className="pf-k">{t("持有人")}</p>
      <span className="pf-photo">
        <Contents>
          <Sigil value={did} size={84} />
        </Contents>
      </span>
      <h3 className={name === "" ? "pf-none" : undefined}>{name === "" ? t("持照人") : name}</h3>
      <dl className="pf-facts">
        <div>
          <dt>{tPassport("签证")}</dt>
          <dd>{fmt.number(visas)}</dd>
        </div>
      </dl>
      <div className="pf-foot">
        <button type="button" className="pf-btn" onClick={onShow}>
          {QR}
          {t("出示")}
        </button>
      </div>
      <Mrz did={did} />
    </div>
  );
}

/** The guest's first page: no holder yet, two ways in (V0.2's). */
function Guest({
  inApp,
  t,
  tPassport,
}: {
  readonly inApp: boolean;
  readonly t: T;
  readonly tPassport: PassportWords["passport"];
}): ReactNode {
  return (
    <div className="pf-face pf-pg pf-me">
      <p className="pf-k">{t("持有人")}</p>
      <h3>{tPassport("欢迎")}</h3>
      {inApp ? (
        <p className="pf-ln pf-bad">{t("当前在应用内置浏览器中打开，建议点右上角在系统浏览器（Safari / Chrome）中打开。")}</p>
      ) : null}
      <div className="pf-col">
        <a className="pf-btn" href="/new">
          {t("注册")}
        </a>
        <a className="pf-btn pf-plain" href="/receive">
          {t("登录")}
        </a>
      </div>
    </div>
  );
}

/** The line that says how long: open at its right end and running off the paper while they live there; closed, with both days, once they left. */
function Span({ p, t }: { readonly p: VisaPage; readonly t: T }): ReactNode {
  if (p.from === undefined) return null;
  if (p.kind === "past" && p.until !== undefined) {
    return (
      <div className="pf-span pf-done">
        <i className="pf-line" />
        <div className="pf-ends">
          <span>{fmt.date(p.from)}</span>
          <span>{t("共 {n} 天", { n: Math.max(1, Math.round((p.until - p.from) / DAY)) })}</span>
          <span>{fmt.date(p.until)}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="pf-span pf-open">
      <i className="pf-line" />
      <div className="pf-ends">
        <span>{t("{date} 起", { date: fmt.date(p.from) })}</span>
        <span>{t("长期")}</span>
      </div>
    </div>
  );
}

function Visa({
  p,
  no,
  guest,
  inApp,
  claim,
  ask,
  onShow,
  t,
  tPassport,
}: {
  readonly p: VisaPage;
  readonly no: number;
  readonly guest: boolean;
  readonly inApp: boolean;
  readonly claim: PassportFace["claim"];
  readonly ask: PassportFace["ask"];
  readonly onShow: () => void;
  readonly t: T;
  readonly tPassport: PassportWords["passport"];
}): ReactNode {
  const [invite, setInvite] = useState("");
  const [note, setNote] = useState("");
  // The seal lands once, the moment they become a resident with this page drawn.
  const was = useRef(p.kind);
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (was.current !== "resident" && p.kind === "resident") setLanded(true);
    was.current = p.kind;
  }, [p.kind]);
  const lived = p.kind === "resident" || p.kind === "past";
  const role = p.coordinator ? tPassport("协调者") : tPassport("居民");
  const line =
    p.kind === "held"
      ? p.inviter !== ""
        ? tPassport("{name} 邀请你", { name: p.inviter })
        : t("邀请你入城")
      : p.kind === "waiting"
        ? t("申请已发送，等待协调者准入")
        : p.kind === "visit"
          ? p.about
          : "";
  const seal = lived ? (
    <span className={`pf-seal${landed ? " pf-thunk" : ""}`}>{role}</span>
  ) : (
    <span className="pf-seal pf-ghost">
      {p.kind === "held"
        ? tPassport("待领取", { $ctx: "护照上签证页的章：邀请给了，还没领" })
        : p.kind === "waiting"
          ? tPassport("待准入")
          : tPassport("参观")}
    </span>
  );
  return (
    <div className={`pf-face pf-pg pf-${p.kind}`} style={{ "--h": p.hue } as CSSProperties}>
      <p className="pf-k">
        {tPassport("签证")}
        {p.closed !== undefined ? (
          <span className="pf-here">{t("城已关闭")}</span>
        ) : p.here ? (
          <span className="pf-here">{tPassport("当前所在")}</span>
        ) : null}
      </p>
      <span className="pf-mark">
        <Contents>
          <Sigil value={p.city} size={62} />
        </Contents>
      </span>
      <h3>{p.name}</h3>
      {lived && p.handle !== "" ? <p className="pf-hdl">@{p.handle}</p> : null}
      {lived ? <Span p={p} t={t} /> : null}
      {line !== "" ? <p className="pf-ln">{line}</p> : null}
      {guest && inApp && (p.kind === "held" || p.kind === "visit") ? (
        <p className="pf-ln pf-bad">{t("当前在应用内置浏览器中打开，建议点右上角在系统浏览器（Safari / Chrome）中打开。")}</p>
      ) : null}
      {p.error !== "" ? <p className="pf-ln pf-bad">{p.error}</p> : null}
      {seal}
      {p.kind === "visit" && !guest ? (
        <>
          <input
            className="pf-field"
            placeholder={t("邀请码（可不填）")}
            value={invite}
            autoComplete="off"
            onChange={(e) => setInvite(e.target.value)}
          />
          {p.admit === "manual" && invite.trim() === "" ? (
            <input
              className="pf-field"
              placeholder={t("自我介绍（可不填）")}
              value={note}
              maxLength={280}
              autoComplete="off"
              onChange={(e) => setNote(e.target.value)}
            />
          ) : null}
        </>
      ) : null}
      <div className="pf-foot">
        {p.kind === "resident" ? (
          <button type="button" className="pf-btn" onClick={onShow}>
            {QR}
            {t("出示")}
          </button>
        ) : guest && (p.kind === "held" || p.kind === "visit") ? (
          <>
            <a className="pf-btn" href="/new">
              {t("注册")}
            </a>
            <a className="pf-btn pf-plain" href="/receive">
              {t("登录")}
            </a>
          </>
        ) : p.kind === "held" ? (
          <button type="button" className="pf-btn" disabled={p.busy} onClick={() => void claim(p.city)}>
            {t("入城")}
          </button>
        ) : p.kind === "visit" ? (
          <button
            type="button"
            className="pf-btn"
            disabled={p.busy || p.offline}
            onClick={() => void (note.trim() !== "" ? ask(p.city, invite, note) : ask(p.city, invite))}
          >
            {tPassport("申请加入")}
            {p.offline ? ` · ${t("要联网")}` : null}
          </button>
        ) : null}
        <span className="pf-pn">{no}</span>
      </div>
    </div>
  );
}

function Blank({
  no,
  onScan,
  t,
  tPassport,
}: {
  readonly no: number;
  readonly onScan: () => void;
  readonly t: T;
  readonly tPassport: PassportWords["passport"];
}): ReactNode {
  return (
    <div className="pf-face pf-pg pf-blank">
      <p className="pf-k">{tPassport("签证")}</p>
      <div className="pf-cen">
        <span className="pf-plus">+</span>
        <b>{t("新的一页")}</b>
        <span>{t("点开邀请链接，或扫邀请码")}</span>
        <button type="button" className="pf-btn pf-plain" onClick={onScan}>
          {tPassport("扫描邀请码")}
        </button>
      </div>
      <div className="pf-foot">
        <span className="pf-pn">{no}</span>
      </div>
    </div>
  );
}
