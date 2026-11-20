/* 护照 (pol): a booklet turned sideways, a page at a time. The cover, the holder, a page for each city, a blank
   page for the next one. A ribbon lies at "now": opened, the booklet falls open there; the pages before it are
   cities the person has left, kept as they were with their dates, on older paper. Each page has one button: 出示
   where they live, 入城 on an invitation. On a wide screen it lies open and grows with the window: the holder's
   page inside the cover, two pages side by side, the ribbon in the spine, an arrow at each side, and under it the
   pages' names. The leaves are drawn here; how they turn is book.ts. Its api comes from packages/app-passport. */
import type { Met, PassportApi, VisaPage } from "@pol/app-kit/views/passport";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { CHEVRON } from "../../v02/lib/frame.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { sigil } from "../../v02/lib/sigil.js";
import { qr, scan } from "../../v02/lib/ui.js";
import type { ViewProps } from "../types.ts";
import { type Book, createBook } from "./book.ts";
import "./passport.css";

// V0.2's passport sentences in its domain, so their translations apply; pol's own in pol-passport.
const t = domain("passport");
const tp = domain("pol-passport");
const tk = domain("kernel");

const DAY = 86_400_000;
/** From this width the booklet lies open, two pages side by side. */
const WIDE = 760;
/** A code older than this was not signed just now (V0.2's 本人). */
const FRESH_MS = 30_000;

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

export function PassportView({ os, api }: ViewProps<PassportApi>) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => api.watch(bump), [api]);
  // What the plugin read may be old by the time the booklet is opened: it reads the cities again.
  useEffect(() => void api.reload(), [api]);
  const box = useRef<HTMLDivElement>(null);
  const bookEl = useRef<HTMLDivElement>(null);
  const namesEl = useRef<HTMLElement>(null);
  const book = useRef<Book | undefined>(undefined);
  /** How wide a page is with the booklet lying open; undefined on a phone, where it is one page at a time. */
  const [pageW, setPageW] = useState<number | undefined>(undefined);
  const wide = pageW !== undefined;
  const [at, setAt] = useState(0);
  /** The page names do not fit in their line: it fades at its ends. */
  const [over, setOver] = useState(false);
  const [shown, setShown] = useState<{ readonly city: string | undefined } | undefined>(undefined);
  const [met, setMet] = useState<Met | undefined>(undefined);

  const holder = api.holder();
  const cities = api.pages();
  const guest = holder.did === undefined;

  const openScan = (): void => {
    scan(os, t("扫码"), "", async (text: string) => {
      const took = await api.take(text);
      if (took.kind === "no") return took.why;
      if (took.kind === "met") setMet(took.met);
      return true;
    });
  };

  // The pages in order: the holder, the cities (those left first), a blank page.
  const pages: PageEntry[] = [
    {
      key: "me",
      name: tp("持有人"),
      old: false,
      alert: false,
      node: guest ? (
        <Guest />
      ) : (
        <HolderPage
          did={holder.did}
          name={holder.name}
          visas={cities.filter((c) => c.kind === "resident").length}
          onShow={() => setShown({ city: undefined })}
        />
      ),
    },
  ];
  // The ribbon lies before the page at this index: the first that is not in the past.
  const ribbon = 1 + (guest ? 0 : api.now());
  for (const p of cities) {
    pages.push({
      key: p.city,
      name: p.name === "" ? p.city : p.name,
      old: p.kind === "past",
      alert: p.kind === "held",
      node: <Visa p={p} no={pages.length + 1} guest={guest} api={api} onShow={() => setShown({ city: p.city })} />,
    });
  }
  pages.push({ key: "blank", name: "", old: false, alert: false, node: <Blank no={pages.length + 1} onScan={openScan} /> });

  const leaves: Leaf[] = [];
  if (wide) {
    // Lying open: the holder's page is pasted inside the cover, and each leaf after it carries two pages.
    leaves.push({ key: "cover", front: <Cover />, back: <div className="pf-face pf-ep">{pages[0]?.node}</div> });
    for (let i = 1; i < pages.length; i += 2) {
      const front = pages[i] as PageEntry;
      leaves.push({ key: front.key, front: front.node, back: pages[i + 1]?.node ?? <div className="pf-face pf-bk" /> });
    }
  } else {
    leaves.push({ key: "cover", front: <Cover />, back: undefined });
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
  const pagesRef = useRef<readonly PageEntry[]>(pages);
  const wideRef = useRef(wide);
  wideRef.current = wide;
  /** The page in view, by its key: when the pages change order it stays in view. */
  const focus = useRef<string | undefined>(undefined);
  /** Something lies over the booklet: a code shown, a person met. */
  const covered = useRef(false);
  covered.current = shown !== undefined || met !== undefined;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = (): void => setPageW(el.clientWidth >= WIDE ? widePage(el.clientWidth, window.innerHeight) : undefined);
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);

  // The booklet is made anew only when it changes between one page and two.
  useLayoutEffect(() => {
    const el = bookEl.current;
    if (!el) return;
    const made = createBook(el, {
      wide,
      onTurn: (turned) => {
        focus.current = pageAt(pagesRef.current, turned, wideRef.current)?.key ?? focus.current;
        setAt(turned);
      },
    });
    book.current = made;
    const open = (): void => {
      if (made.turned() === 0) made.go(openRef.current, 60);
    };
    el.addEventListener("book:open", open);
    // It opens by itself a moment after it is drawn, as a booklet falls open at its ribbon.
    const timer = setTimeout(open, 420);
    return () => {
      clearTimeout(timer);
      el.removeEventListener("book:open", open);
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
    // An invitation was just taken: the booklet turns to its city.
    const want = api.turnTo();
    if (want !== undefined) {
      const i = pages.findIndex((p) => p.key === want);
      if (i >= 0) b.go(turnOf(i, wide), 60);
    }
  });

  const names = spreads.map((s) => s.pages.map((p) => p.name).join("\t")).join("\n");
  const moved = useRef(false);
  // The names are one line. The open pair is kept in its middle, and the line fades at its ends when it does not fit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the names, the open pair or the booklet's size change
  useLayoutEffect(() => {
    const el = namesEl.current;
    if (!el) return;
    const row = el.firstElementChild;
    setOver(row instanceof HTMLElement && row.offsetWidth > el.clientWidth);
    const on = el.querySelector<HTMLElement>(".pf-on");
    if (!on || typeof el.scrollTo !== "function") return;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion:reduce)").matches;
    // The first time it is put there with no sliding.
    el.scrollTo({ left: on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2, behavior: moved.current && !calm ? "smooth" : "auto" });
    moved.current = true;
  }, [names, at, pageW]);

  // Lying open: a wheel over the names moves them sideways, and the arrow keys turn the pages wherever the focus
  // is, but in a field being typed in or under something that lies over the booklet.
  useEffect(() => {
    if (!wide) return;
    const el = namesEl.current;
    const wheel = (e: WheelEvent): void => {
      if (!el || el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    const key = (e: KeyboardEvent): void => {
      const b = book.current;
      const from = e.target instanceof Element ? e.target : null;
      if (!b || covered.current || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // The booklet hears its own keys (book.ts).
      if (from?.closest("input, textarea, select, [contenteditable]") || bookEl.current?.contains(from)) return;
      if (e.key === "ArrowRight") turnOn(b, openRef.current);
      else if (e.key === "ArrowLeft") b.go(b.turned() - 1);
    };
    el?.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("keydown", key);
    return () => {
      el?.removeEventListener("wheel", wheel);
      window.removeEventListener("keydown", key);
    };
  }, [wide]);

  const shownCity = shown?.city === undefined ? undefined : cities.find((c) => c.city === shown.city);

  return (
    <div className={`ppf${wide ? " pf-wide" : ""}`} ref={box} style={wide ? ({ "--pf-W": `${pageW}px` } as CSSProperties) : undefined}>
      <header className="pf-hd">
        <a className="pf-ic" href="/" aria-label={t("返回桌面")}>
          <Raw html={CHEVRON} />
        </a>
        <button type="button" className="pf-ic" aria-label={t("扫码")} onClick={openScan}>
          {SCAN}
        </button>
      </header>
      <div className="pf-mid">
        {wide ? (
          <button
            type="button"
            className="pf-nav"
            aria-label={tp("上一页")}
            disabled={at <= 0}
            onClick={() => book.current?.go(book.current.turned() - 1)}
            onPointerEnter={() => book.current?.peek(-1, true)}
            onPointerLeave={() => book.current?.peek(-1, false)}
          >
            <Raw html={CHEVRON} />
          </button>
        ) : null}
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the booklet takes the arrow keys */}
        {/* biome-ignore lint/a11y/useSemanticElements: a booklet of leaves, not a form's fieldset */}
        <div className="pf-book" ref={bookEl} tabIndex={0} role="group" aria-label={tp("护照，左右翻页")} data-last={last}>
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
            aria-label={tp("回到现在")}
            onClick={() => book.current?.go(now, 60)}
          />
          <i className="pf-gutter" />
        </div>
        {wide ? (
          <button
            type="button"
            className="pf-nav pf-next"
            aria-label={tp("下一页")}
            disabled={at >= last}
            onClick={() => {
              if (book.current) turnOn(book.current, openAt);
            }}
            onPointerEnter={() => book.current?.peek(1, true)}
            onPointerLeave={() => book.current?.peek(1, false)}
          >
            <Raw html={CHEVRON} />
          </button>
        ) : null}
      </div>
      {wide ? (
        <nav className={`pf-idx${spreads.length < 2 ? " pf-none" : ""}${over ? " pf-over" : ""}`} ref={namesEl}>
          <div className="pf-row">
            {spreads.map((s) => [
              s.pages[0]?.key === markAt ? <i className="pf-rb" key={`ribbon ${s.turned}`} /> : null,
              <div className={s.turned === at ? "pf-pair pf-on" : "pf-pair"} key={s.turned}>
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
            const turned = k + 1;
            const cls = `pf-dot${turned === at ? " pf-on" : ""}${turned > 1 && turned < now ? " pf-old" : ""}${pages[k]?.alert ? " pf-alert" : ""}`;
            return [
              turned === now ? <i className="pf-rb" key="ribbon" /> : null,
              <button type="button" className={cls} key={turned} onClick={() => book.current?.go(turned)}>
                <i />
                <span className="pf-hidden">{tp("第 {n} 页", { n: turned })}</span>
              </button>,
            ];
          })}
        </nav>
      )}
      {shown && holder.did !== undefined ? (
        <CodeSheet
          api={api}
          did={holder.did}
          name={holder.name}
          city={shown.city}
          label={shownCity ? (shownCity.coordinator ? t("{city} · 协调者", { city: shownCity.name }) : t("{city} · 居民", { city: shownCity.name })) : ""}
          onClose={() => setShown(undefined)}
        />
      ) : null}
      {met ? <MetSheet met={met} onClose={() => setMet(undefined)} /> : null}
    </div>
  );
}

function Cover() {
  return (
    <div className="pf-face pf-cv">
      <span className="pf-zu">ZUZALU</span>
      <i className="pf-emb" role="img" aria-label="Zuzalu" />
      <span className="pf-hint">{tp("点一下翻开")}</span>
    </div>
  );
}

/** The two lines at the foot of the holder's page: only their look, set from the DID, the same each time. */
function Mrz({ did }: { did: string }) {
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

function HolderPage({ did, name, visas, onShow }: { did: string; name: string; visas: number; onShow: () => void }) {
  return (
    <div className="pf-face pf-pg pf-me">
      <p className="pf-k">{tp("持有人")}</p>
      <span className="pf-photo">
        <Raw html={sigil(did, 84)} />
      </span>
      <h3 className={name === "" ? "pf-none" : undefined}>{name === "" ? tp("持照人") : name}</h3>
      <dl className="pf-facts">
        <div>
          <dt>{t("签证")}</dt>
          <dd>{fmt.number(visas)}</dd>
        </div>
      </dl>
      <div className="pf-foot">
        <button type="button" className="pf-btn" onClick={onShow}>
          {QR}
          {tp("出示")}
        </button>
      </div>
      <Mrz did={did} />
    </div>
  );
}

/** The guest's first page: no holder yet, two ways in (V0.2's). */
function Guest() {
  return (
    <div className="pf-face pf-pg pf-me">
      <p className="pf-k">{tp("持有人")}</p>
      <h3>{t("欢迎")}</h3>
      <div className="pf-col">
        <a className="pf-btn" href="/new">
          {t("新建身份")}
        </a>
        <a className="pf-btn pf-plain" href="/receive">
          {t("登录已有账号")}
        </a>
      </div>
    </div>
  );
}

/** The line that says how long: open at its right end and running off the paper while they live there; closed, with both days, once they left. */
function Span({ p }: { p: VisaPage }) {
  if (p.from === undefined) return null;
  if (p.kind === "past" && p.until !== undefined) {
    return (
      <div className="pf-span pf-done">
        <i className="pf-line" />
        <div className="pf-ends">
          <span>{fmt.date(p.from)}</span>
          <span>{tp("共 {n} 天", { n: Math.max(1, Math.round((p.until - p.from) / DAY)) })}</span>
          <span>{fmt.date(p.until)}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="pf-span pf-open">
      <i className="pf-line" />
      <div className="pf-ends">
        <span>{tp("{date} 起", { date: fmt.date(p.from) })}</span>
        <span>{tp("长期")}</span>
      </div>
    </div>
  );
}

function Visa({ p, no, guest, api, onShow }: { p: VisaPage; no: number; guest: boolean; api: PassportApi; onShow: () => void }) {
  const [invite, setInvite] = useState("");
  // The seal lands once, the moment they become a resident with this page drawn.
  const was = useRef(p.kind);
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (was.current !== "resident" && p.kind === "resident") setLanded(true);
    was.current = p.kind;
  }, [p.kind]);
  const lived = p.kind === "resident" || p.kind === "past";
  const role = p.coordinator ? t("协调者") : t("居民");
  const line =
    p.kind === "held"
      ? p.inviter !== ""
        ? t("{name} 邀请你", { name: p.inviter })
        : tp("邀请你入城")
      : p.kind === "waiting"
        ? tp("申请已发送，等待协调者准入")
        : p.kind === "visit"
          ? p.about
          : "";
  const seal = lived ? (
    <span className={`pf-seal${landed ? " pf-thunk" : ""}`}>{role}</span>
  ) : (
    <span className="pf-seal pf-ghost">
      {p.kind === "held" ? t("待领取", { $ctx: "护照上签证页的章：邀请给了，还没领" }) : p.kind === "waiting" ? t("待准入") : t("参观")}
    </span>
  );
  return (
    <div className={`pf-face pf-pg pf-${p.kind}`} style={{ "--h": p.hue } as CSSProperties}>
      <p className="pf-k">
        {t("签证")}
        {p.here ? <span className="pf-here">{t("当前所在")}</span> : null}
      </p>
      <span className="pf-mark">
        <Raw html={sigil(p.city, 62)} />
      </span>
      <h3>{p.name}</h3>
      {lived && p.handle !== "" ? <p className="pf-hdl">@{p.handle}</p> : null}
      {lived ? <Span p={p} /> : null}
      {line !== "" ? <p className="pf-ln">{line}</p> : null}
      {p.error !== "" ? <p className="pf-ln pf-bad">{p.error}</p> : null}
      {seal}
      {p.kind === "visit" && !guest ? (
        <input className="pf-field" placeholder={tp("邀请码（可不填）")} value={invite} autoComplete="off" onChange={(e) => setInvite(e.target.value)} />
      ) : null}
      <div className="pf-foot">
        {p.kind === "resident" ? (
          <button type="button" className="pf-btn" onClick={onShow}>
            {QR}
            {tp("出示")}
          </button>
        ) : guest && (p.kind === "held" || p.kind === "visit") ? (
          <a className="pf-btn" href="/new">
            {t("新建身份")}
          </a>
        ) : p.kind === "held" ? (
          <button type="button" className="pf-btn" disabled={p.busy} onClick={() => void api.claim(p.city)}>
            {tp("入城")}
          </button>
        ) : p.kind === "visit" ? (
          <button type="button" className="pf-btn" disabled={p.busy} onClick={() => void api.ask(p.city, invite)}>
            {t("申请加入")}
          </button>
        ) : null}
        <span className="pf-pn">{no}</span>
      </div>
    </div>
  );
}

function Blank({ no, onScan }: { no: number; onScan: () => void }) {
  return (
    <div className="pf-face pf-pg pf-blank">
      <p className="pf-k">{t("签证")}</p>
      <div className="pf-cen">
        <span className="pf-plus">+</span>
        <b>{tp("新的一页")}</b>
        <span>{tp("点开邀请链接，或扫邀请码")}</span>
        <button type="button" className="pf-btn pf-plain" onClick={onScan}>
          {t("扫描邀请码")}
        </button>
      </div>
      <div className="pf-foot">
        <span className="pf-pn">{no}</span>
      </div>
    </div>
  );
}

/** 出示: the code for the page it was pressed on, signed again every `redoMs`; the line under it runs out as it ages. */
function CodeSheet({
  api,
  did,
  name,
  city,
  label,
  onClose,
}: {
  api: PassportApi;
  did: string;
  name: string;
  city: string | undefined;
  label: string;
  onClose: () => void;
}) {
  const [drawn, setDrawn] = useState<{ readonly svg: string; readonly n: number }>({ svg: "", n: 0 });
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let on = true;
    const sign = async (): Promise<void> => {
      try {
        const svg = String(await qr(await api.code(city)));
        if (on) setDrawn((was) => ({ svg, n: was.n + 1 }));
      } catch (err) {
        if (on) setFailed(err instanceof Error ? err.message : String(err));
      }
    };
    void sign();
    const timer = setInterval(() => void sign(), api.redoMs);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [api, city]);
  return (
    <>
      <button type="button" className="pf-veil" aria-label={tk("关闭")} onClick={onClose} />
      <div className="pf-sheet pf-code" role="dialog" aria-label={t("身份码")}>
        <div className="pf-card">
          <div className="pf-who">
            <span className="pf-av">
              <Raw html={sigil(did, 46)} />
            </span>
            <div>
              <b>{name === "" ? tp("持照人") : name}</b>
              {label !== "" ? <small>{label}</small> : null}
            </div>
          </div>
          <span className="pf-qr">
            <Raw html={drawn.svg} />
          </span>
          {failed !== "" ? <small>{failed}</small> : null}
          <div className="pf-tick">
            <i key={drawn.n} style={{ animationDuration: `${api.redoMs}ms` }} />
          </div>
        </div>
      </div>
    </>
  );
}

/** 相遇: the person whose code was just checked, as their own page; 本人 while the code is fresh. */
function MetSheet({ met, onClose }: { met: Met; onClose: () => void }) {
  const age = Math.max(0, Date.now() - met.at);
  const where =
    met.city === ""
      ? ""
      : met.standing === "coordinator"
        ? t("{city} · 协调者", { city: met.cityName })
        : met.standing === "resident"
          ? t("{city} · 居民", { city: met.cityName })
          : met.standing === "not"
            ? tp("不是{city}居民", { city: met.cityName })
            : tp("{city} · 未能核实", { city: met.cityName });
  return (
    <>
      <button type="button" className="pf-veil" aria-label={tk("关闭")} onClick={onClose} />
      <div className="pf-sheet pf-met" role="dialog" aria-label={t("相遇")}>
        <div className="pf-metpage">
          <div className="pf-face pf-pg pf-me">
            <p className="pf-k">{tp("持有人")}</p>
            <span className="pf-photo">
              <Raw html={sigil(met.who, 84)} />
            </span>
            <h3 className={met.name === "" ? "pf-none" : undefined}>{met.name === "" ? `${met.who.slice(0, 16)}…` : met.name}</h3>
            {where !== "" ? <p className="pf-ln">{where}</p> : null}
            <p className="pf-ln">{tp("签名已按 TA 的身份文档核验")}</p>
            {age <= FRESH_MS ? (
              <span className="pf-seal pf-okay">{t("本人")}</span>
            ) : (
              <span className="pf-seal pf-ghost">{tp("{n} 秒前生成", { n: Math.round(age / 1000) })}</span>
            )}
          </div>
        </div>
        <button type="button" className="pf-big" onClick={onClose}>
          {tk("关闭")}
        </button>
      </div>
    </>
  );
}
