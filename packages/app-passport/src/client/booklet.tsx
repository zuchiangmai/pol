import type { EntryProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Booklet, HeldVisaInvite, Met, PassportModel, Took, VisaPage, Wanted } from "../model.ts";
import { type Book, createBook } from "./book.ts";
import { type InvitationBrowser, type InvitationIdentity, InvitationView } from "./invitation.tsx";
import "@pol/ui-kit/kiln.css";
import "./passport.css";

export { pass } from "./pass-widget.ts";

import { CodeSheet, Contents, MetSheet, type PassportWords, ScanSheet } from "./sheets.tsx";

const DAY = 86_400_000;
const WIDE = 760;

export interface PassportBrowser extends InvitationBrowser {
  readonly measure: (box: HTMLElement, fit: (width: number, height: number) => void) => () => void;
  readonly arrows: (turn: (key: "ArrowLeft" | "ArrowRight", from: Element | null) => void) => () => void;
  readonly sideways: (row: HTMLElement) => () => void;
  readonly calm: () => boolean;
  readonly embedded?: () => boolean;
  readonly lens: (box: HTMLElement, onCode: (code: string) => void) => () => void;
}

export interface PassportFace extends PassportBrowser, InvitationIdentity {
  readonly hooks: {
    readonly booklet: Source<Booklet>;
    readonly wanted: Source<Wanted | null>;
    readonly held: Source<HeldVisaInvite | null>;
  };
  readonly words: PassportWords;
  readonly code: (city: string | undefined) => Promise<string>;
  readonly claim: (city: string, keep?: boolean) => Promise<void>;
  readonly settle: (city: string, keep: boolean) => Promise<void>;
  readonly ask: (city: string, invitation: string, note?: string) => Promise<void>;
  readonly take: (text: string) => Promise<Took>;
  readonly turned: PassportModel["turned"];
  readonly giveCode?: (code: string) => boolean;
}

export type PassportProps = EntryProps<"main", PassportFace, "passport.garden", "pol-passport">;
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
  readonly name: string;
  readonly old: boolean;
  readonly alert: boolean;
}

interface Leaf {
  readonly key: string;
  readonly front: ReactNode;
  readonly back: ReactNode | undefined;
}

const RATIO = 1.4167;

export function widePage(width: number, height: number): number {
  const high = Math.max(380, Math.min(660, Math.min(height, 880) - 240));
  return Math.floor(Math.min(high / RATIO, (width - 232) / 2));
}

const turnOf = (p: number, wide: boolean): number => (wide ? Math.floor(p / 2) + 1 : p + 1);
const pageAt = (pages: readonly PageEntry[], turned: number, wide: boolean): PageEntry | undefined =>
  turned === 0 ? undefined : wide ? (pages[2 * turned - 1] ?? pages[2 * turned - 2]) : pages[turned - 1];
const turnOn = (b: Book, openAt: number): void => {
  if (b.turned() === 0) b.go(openAt, 60);
  else b.go(b.turned() + 1);
};

export function PassportPage({
  sub,
  useBooklet,
  useWanted,
  useHeld,
  usePanelInfo,
  renderSlot,
  renderFactorySlot,
  go,
  words,
  code,
  claim,
  settle,
  ask,
  take,
  turned,
  giveCode,
  prepareDraft,
  makePreparedCard,
  claimWithNewPassport,
  signInWithKey,
  signInWithSheet,
  enterCity,
  bootedDid,
  readCityError,
  measure,
  arrows,
  sideways,
  calm,
  embedded,
  lens,
  mountIsland,
  copyText,
  downloadBlob,
  originHost,
  measureRect,
  animateFromRect,
  t,
}: PassportProps): ReactNode {
  const holder = useBooklet((b) => b.holder);
  const cities = useBooklet((b) => b.pages);
  const past = useBooklet((b) => b.now);
  const wanted = useWanted((w) => w);
  const held = useHeld((h) => h);
  const inApp = embedded?.() === true;
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const bookEl = useRef<HTMLDivElement>(null);
  const namesEl = useRef<HTMLElement>(null);
  const rowEl = useRef<HTMLDivElement>(null);
  const onEl = useRef<HTMLDivElement | null>(null);
  const book = useRef<Book | undefined>(undefined);
  const [pageW, setPageW] = useState<number | undefined>(undefined);
  const wide = pageW !== undefined;
  const [at, setAt] = useState(0);
  const [over, setOver] = useState(false);
  const [opened, setShown] = useState<{ readonly city: string | undefined } | undefined>(undefined);
  const [met, setMet] = useState<Met | undefined>(undefined);
  const [scanOpen, setScanning] = useState(false);
  const asked = usePanelInfo((info) => info.hash);
  const shown = opened ?? (asked === "#code" ? { city: undefined } : undefined);
  const scanning = scanOpen || asked === "#scan";
  const unask = (): void => {
    if (asked === "#code" || asked === "#scan") go("/passport", { replace: true });
  };

  const guest = holder.did === undefined;
  const openScan = (): void => setScanning(true);
  const onCode = async (text: string): Promise<true | string> => {
    const took = await take(text);
    if (took.kind === "no") return took.why;
    if (took.kind === "login") return giveCode?.(took.code) ? true : words.os("This code isn’t valid.");
    if (took.kind === "met") setMet(took.met);
    return true;
  };

  const pages: PageEntry[] = [
    {
      key: "me",
      name: t("Holder"),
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
  const ribbon = 1 + (guest ? 0 : past);
  for (const p of cities) {
    pages.push({
      key: p.city,
      name: p.name === "" ? p.city : p.name,
      old: p.kind === "past",
      alert: p.kind === "held" || p.reserved !== undefined || p.assigned !== undefined,
      node: (
        <Visa
          p={p}
          no={pages.length + 1}
          guest={guest}
          inApp={inApp}
          claim={claim}
          settle={settle}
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
    leaves.push({ key: "cover", front: <Cover t={t} />, back: <div className="pf-face pf-ep">{pages[0]?.node}</div> });
    for (let i = 1; i < pages.length; i += 2) {
      const front = pages[i] as PageEntry;
      leaves.push({ key: front.key, front: front.node, back: pages[i + 1]?.node ?? <div className="pf-face pf-bk" /> });
    }
  } else {
    leaves.push({ key: "cover", front: <Cover t={t} />, back: undefined });
    for (const p of pages) leaves.push({ key: p.key, front: p.node, back: undefined });
  }
  const last = wide && pages.length % 2 === 1 ? leaves.length : leaves.length - 1;
  const now = turnOf(ribbon, wide);
  const openAt = ribbon < pages.length - 1 ? now : 1;

  const spreads: { readonly turned: number; readonly pages: readonly PageEntry[] }[] = [];
  if (wide) {
    for (let n = 1; n <= last; n++) {
      const pair = [pages[2 * n - 2], pages[2 * n - 1]].filter((p): p is PageEntry => p !== undefined && p.name !== "");
      if (pair.length > 0) spreads.push({ turned: n, pages: pair });
    }
  }
  const markAt = ribbon > 1 ? pages[ribbon]?.key : undefined;

  const openRef = useRef(openAt);
  openRef.current = openAt;
  const guestRef = useRef(guest);
  guestRef.current = guest;
  const pagesRef = useRef<readonly PageEntry[]>(pages);
  const wideRef = useRef(wide);
  wideRef.current = wide;
  const focus = useRef<string | undefined>(undefined);
  const covered = useRef(false);
  covered.current = shown !== undefined || met !== undefined || scanning;
  const answered = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (!frame) return;
    return measure(frame, (width, height) => setPageW(width >= WIDE ? widePage(width, height) : undefined));
  }, [frame, measure]);

  const panelPath = usePanelInfo((info) => info.path);
  const panelSearch = usePanelInfo((info) => info.search);
  const panelFrom = usePanelInfo((info) => info.from);
  const isWelcome = panelPath === "/passport/welcome";
  const isSubPage = sub !== "" || panelPath.startsWith("/passport/");

  useLayoutEffect(() => {
    if (isWelcome) return;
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
    if (!wide && guestRef.current) {
      made.set(openRef.current);
      return () => {
        made.destroy();
        book.current = undefined;
      };
    }
    const timer = setTimeout(open, 420);
    return () => {
      clearTimeout(timer);
      made.destroy();
      book.current = undefined;
    };
  }, [wide, isWelcome]);

  const order = pages.map((p) => p.key).join("\n");
  const drawn = useRef(order);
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
    el.scrollTo({ left: on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2, behavior: moved.current && !calm() ? "smooth" : "auto" });
    moved.current = true;
  }, [names, at, pageW, calm]);

  useEffect(() => {
    const el = namesEl.current;
    if (!wide || !el) return;
    return sideways(el);
  }, [wide, sideways]);
  useEffect(() => {
    if (!wide) return;
    return arrows((key, from) => {
      const b = book.current;
      if (!b || covered.current || (from !== null && bookEl.current?.contains(from))) return;
      if (key === "ArrowRight") turnOn(b, openRef.current);
      else b.go(b.turned() - 1);
    });
  }, [wide, arrows]);

  const shownCity = shown?.city === undefined ? undefined : cities.find((c) => c.city === shown.city);
  const passportTitle = words.passport("Passport");
  const scanAction = (
    <button type="button" className="pf-ic" aria-label={words.passport("Scan")} onClick={openScan}>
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
      back={{
        label: isSubPage || panelFrom !== undefined ? words.os("Back") : words.passport("Home"),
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
        ...(isSubPage ? { goBack: "/passport" } : {}),
        actions: scanAction,
      },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  return (
    <div
      className={`ppf${wide ? " pf-wide" : ""}${isWelcome ? " pf-inv-mode" : ""}`}
      ref={setFrame}
      style={wide ? ({ "--pf-W": `${pageW}px` } as CSSProperties) : undefined}
    >
      {bar}
      {line}
      {isWelcome ? (
        <InvitationView
          held={held}
          holder={holder}
          visa={held ? cities.find((c) => c.city === held.city) : cities[0]}
          visasCount={cities.filter((c) => c.kind === "resident").length}
          wide={wide}
          search={panelSearch}
          renderGarden={(h) => (renderSlot ? renderSlot("passport.garden", { sub: h }) : null)}
          claim={claim}
          go={go}
          words={words}
          t={t}
          prepareDraft={prepareDraft}
          makePreparedCard={makePreparedCard}
          claimWithNewPassport={claimWithNewPassport}
          signInWithKey={signInWithKey}
          signInWithSheet={signInWithSheet}
          enterCity={enterCity}
          bootedDid={bootedDid}
          readCityError={readCityError}
          mountIsland={mountIsland}
          copyText={copyText}
          downloadBlob={downloadBlob}
          originHost={originHost}
          measureRect={measureRect}
          animateFromRect={animateFromRect}
          calm={calm}
        />
      ) : (
        <>
          <div className="pf-mid">
            {wide ? (
              <button
                type="button"
                className="pf-nav"
                aria-label={t("Previous Page")}
                disabled={at <= 0}
                onClick={() => book.current?.go(book.current.turned() - 1)}
                onPointerEnter={() => book.current?.peek(-1, true)}
                onPointerLeave={() => book.current?.peek(-1, false)}
              >
                <Chevron />
              </button>
            ) : null}
            {/* biome-ignore lint/a11y/useSemanticElements: a booklet of leaves, not a form's fieldset */}
            <div
              className="pf-book"
              ref={bookEl}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the booklet takes the arrow keys
              tabIndex={0}
              role="group"
              aria-label={t("Passport, turn pages left or right")}
              data-last={last}
            >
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
                aria-label={t("Back to Now")}
                onClick={() => book.current?.go(now, 60)}
              />
              <i className="pf-gutter" />
            </div>
            {wide ? (
              <button
                type="button"
                className="pf-nav pf-next"
                aria-label={t("Next Page")}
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
                    <span className="pf-hidden">{t("Page {n}", { n })}</span>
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
                    ? words.passport("{city} · Coordinator", { city: shownCity.name })
                    : words.passport("{city} · Resident", { city: shownCity.name })
                  : ""
              }
              frame={frame}
              onClose={() => {
                setShown(undefined);
                unask();
              }}
              t={t}
              words={words}
            />
          ) : null}
          {met ? <MetSheet met={met} frame={frame} onClose={() => setMet(undefined)} t={t} words={words} /> : null}
          {scanning ? (
            <ScanSheet
              lens={lens}
              onCode={onCode}
              onClose={() => {
                setScanning(false);
                unask();
              }}
              words={words}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function Cover({ t }: { readonly t: T }): ReactNode {
  return (
    <div className="pf-face pf-cv">
      <span className="pf-zu">ZUZALU</span>
      <i className="pf-emb" role="img" aria-label="Zuzalu" />
      <span className="pf-hint">{t("Select to open")}</span>
    </div>
  );
}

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
      <p className="pf-k">{t("Holder")}</p>
      <span className="pf-photo">
        <Contents>
          <Sigil value={did} size={84} />
        </Contents>
      </span>
      <h3 className={name === "" ? "pf-none" : undefined}>{name === "" ? t("Holder", { $ctx: "name placeholder" }) : name}</h3>
      <dl className="pf-facts">
        <div>
          <dt>{tPassport("Visa")}</dt>
          <dd>{fmt.number(visas)}</dd>
        </div>
      </dl>
      <div className="pf-foot">
        <button type="button" className="pf-btn" onClick={onShow}>
          {QR}
          {t("Show")}
        </button>
      </div>
      <Mrz did={did} />
    </div>
  );
}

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
      <p className="pf-k">{t("Holder")}</p>
      <h3>{tPassport("Welcome")}</h3>
      {inApp ? (
        <p className="pf-ln pf-bad">
          {t(
            "You’re in an in-app browser. Open the menu in the top-right corner and open this page in your system browser, like Safari or Chrome.",
          )}
        </p>
      ) : null}
      <div className="pf-col">
        <a className="pf-btn" href="/new">
          {t("Sign Up")}
        </a>
        <a className="pf-btn pf-plain" href="/receive">
          {t("Sign In")}
        </a>
      </div>
    </div>
  );
}

function Span({ p, t }: { readonly p: VisaPage; readonly t: T }): ReactNode {
  if (p.from === undefined) return null;
  if (p.kind === "past" && p.until !== undefined) {
    return (
      <div className="pf-span pf-done">
        <i className="pf-line" />
        <div className="pf-ends">
          <span>{fmt.date(p.from)}</span>
          <span>{t("{n} days", { n: Math.max(1, Math.round((p.until - p.from) / DAY)) })}</span>
          <span>{fmt.date(p.until)}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="pf-span pf-open">
      <i className="pf-line" />
      <div className="pf-ends">
        <span>{t("Since {date}", { date: fmt.date(p.from) })}</span>
        <span>{t("Ongoing")}</span>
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
  settle,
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
  readonly settle: PassportFace["settle"];
  readonly ask: PassportFace["ask"];
  readonly onShow: () => void;
  readonly t: T;
  readonly tPassport: PassportWords["passport"];
}): ReactNode {
  const [invite, setInvite] = useState("");
  const [note, setNote] = useState("");
  const was = useRef(p.kind);
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (was.current !== "resident" && p.kind === "resident") setLanded(true);
    was.current = p.kind;
  }, [p.kind]);
  const lived = p.kind === "resident" || p.kind === "past";
  const choose = !guest && (p.reserved !== undefined || p.assigned !== undefined);
  const role = p.coordinator ? tPassport("Coordinator") : tPassport("Resident");
  const line =
    p.kind === "held"
      ? p.inviter !== ""
        ? tPassport("{name} invites you", { name: p.inviter })
        : t("You’re invited to join")
      : p.kind === "waiting"
        ? t("Application sent. Waiting for a coordinator to admit you.")
        : p.kind === "visit"
          ? p.about
          : "";
  const seal = lived ? (
    <span className={`pf-seal${landed ? " pf-thunk" : ""}`}>{role}</span>
  ) : (
    <span className="pf-seal pf-ghost">
      {p.kind === "held"
        ? tPassport("Unclaimed", { $ctx: "Visa page stamp on the passport: invitation sent, not yet claimed" })
        : p.kind === "waiting"
          ? tPassport("Awaiting admission")
          : tPassport("Visiting")}
    </span>
  );
  return (
    <div className={`pf-face pf-pg pf-${p.kind}${choose ? " pf-choose" : ""}`} style={{ "--h": p.hue } as CSSProperties}>
      <p className="pf-k">
        {tPassport("Visa")}
        {p.closed !== undefined ? (
          <span className="pf-here">{t("City closed")}</span>
        ) : p.here ? (
          <span className="pf-here">{tPassport("You’re here")}</span>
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
      {p.reserved !== undefined || p.assigned !== undefined ? (
        <p className="pf-ln">{t("Reserved for you: @{name} and its garden", { name: p.reserved ?? p.assigned ?? "" })}</p>
      ) : null}
      {guest && inApp && (p.kind === "held" || p.kind === "visit") ? (
        <p className="pf-ln pf-bad">
          {t(
            "You’re in an in-app browser. Open the menu in the top-right corner and open this page in your system browser, like Safari or Chrome.",
          )}
        </p>
      ) : null}
      {p.error !== "" ? <p className="pf-ln pf-bad">{p.error}</p> : null}
      {seal}
      {p.kind === "visit" && !guest ? (
        <>
          <input
            className="pf-field"
            placeholder={t("Invite code (optional)")}
            value={invite}
            autoComplete="off"
            onChange={(e) => setInvite(e.target.value)}
          />
          {p.admit === "manual" && invite.trim() === "" ? (
            <input
              className="pf-field"
              placeholder={t("Introduction (optional)")}
              value={note}
              maxLength={280}
              autoComplete="off"
              onChange={(e) => setNote(e.target.value)}
            />
          ) : null}
        </>
      ) : null}
      <div className="pf-foot">
        {p.reserved !== undefined && !guest ? (
          <>
            <button type="button" className="pf-btn" disabled={p.busy} onClick={() => void claim(p.city)}>
              {p.handle !== "" && p.handle !== p.reserved
                ? t("Claim and Switch to @{name}", { name: p.reserved })
                : t("Claim", { $ctx: "Button: take the name and garden a reserved visa keeps" })}
            </button>
            {p.handle !== "" && p.handle !== p.reserved ? (
              <button type="button" className="pf-btn pf-plain" disabled={p.busy} onClick={() => void claim(p.city, true)}>
                {t("Claim, Keep @{handle}", { handle: p.handle })}
              </button>
            ) : null}
          </>
        ) : p.assigned !== undefined && !guest ? (
          <>
            <button type="button" className="pf-btn" disabled={p.busy} onClick={() => void settle(p.city, false)}>
              {t("Switch to @{name}", { name: p.assigned })}
            </button>
            <button type="button" className="pf-btn pf-plain" disabled={p.busy} onClick={() => void settle(p.city, true)}>
              {t("Keep @{handle}", { handle: p.handle })}
            </button>
          </>
        ) : p.kind === "resident" ? (
          <button type="button" className="pf-btn" onClick={onShow}>
            {QR}
            {t("Show")}
          </button>
        ) : guest && (p.kind === "held" || p.kind === "visit") ? (
          <>
            <a className="pf-btn" href="/new">
              {t("Sign Up")}
            </a>
            <a className="pf-btn pf-plain" href="/receive">
              {t("Sign In")}
            </a>
          </>
        ) : p.kind === "held" ? (
          <button type="button" className="pf-btn" disabled={p.busy} onClick={() => void claim(p.city)}>
            {t("Join")}
          </button>
        ) : p.kind === "visit" ? (
          <button
            type="button"
            className="pf-btn"
            disabled={p.busy || p.offline}
            onClick={() => void (note.trim() !== "" ? ask(p.city, invite, note) : ask(p.city, invite))}
          >
            {tPassport("Apply to Join")}
            {p.offline ? ` · ${t("needs a connection")}` : null}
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
      <p className="pf-k">{tPassport("Visa")}</p>
      <div className="pf-cen">
        <span className="pf-plus">+</span>
        <b>{t("New page")}</b>
        <span>{t("Open an invite link, or scan an invite code.")}</span>
        <button type="button" className="pf-btn pf-plain" onClick={onScan}>
          {tPassport("Scan Invite Code")}
        </button>
      </div>
      <div className="pf-foot">
        <span className="pf-pn">{no}</span>
      </div>
    </div>
  );
}
