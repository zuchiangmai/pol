import type { LivePackQuote } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { ThumbsUp } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Archive, ArcLiveReport, Block, Chan } from "../model.ts";
import type { Names, T } from "./face.ts";
import { nameOf } from "./home.tsx";
import { blockHrefOf } from "./lib/routes.ts";
import { clock } from "./lib/tape.ts";

interface SeatBlock {
  readonly key: string;
  readonly slot: number;
  readonly n: number;
}

const W = 328;
const H = 182;
const R = 148;

function hemicycle(n: number): {
  readonly w: number;
  readonly h: number;
  readonly r: number;
  readonly seats: readonly { readonly x: number; readonly y: number }[];
} {
  const N = Math.max(0, Math.floor(n));
  const cx = W / 2;
  const cy = H - 15;
  if (!N) return { w: W, h: H, r: 0, seats: [] };
  const few = N < 8;
  const rows = few ? 1 : Math.max(2, Math.round(Math.sqrt(N / 4)));
  const gap = few ? 27 : Math.min(27, (R - 36) / (rows - 1));
  const radii = few ? [R - 2 * gap] : Array.from({ length: rows }, (_, i) => R - (rows - 1 - i) * gap);
  const sum = radii.reduce((a, b) => a + b, 0);
  const raw = radii.map((r) => (N * r) / sum);
  const per = raw.map(Math.floor);
  let rest = N - per.reduce((a, b) => a + b, 0);
  raw
    .map((x, i): [number, number] => [x - Math.floor(x), i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .forEach(([, i]) => {
      if (rest > 0) {
        per[i] = (per[i] ?? 0) + 1;
        rest -= 1;
      }
    });
  const seats: { a: number; r: number; x: number; y: number }[] = [];
  radii.forEach((r, i) => {
    const k = per[i] ?? 0;
    for (let j = 0; j < k; j++) {
      const a = Math.PI - (Math.PI * (j + 0.5)) / k;
      seats.push({ a, r, x: cx + r * Math.cos(a), y: cy - r * Math.sin(a) });
    }
  });
  seats.sort((p, q) => p.a - q.a || p.r - q.r);
  const tight = Math.min(gap, ...per.map((k, i) => (k ? (Math.PI * (radii[i] ?? 0)) / k : gap)));
  return { w: W, h: H, r: tight * 0.39, seats: seats.map((s) => ({ x: s.x, y: s.y })) };
}

const slotCls = (slot: number): string => (slot >= 0 && slot <= 4 ? `ar-lr-s${slot}` : "ar-lr-u");

function seatBlocksOf(
  views: readonly { readonly id: number; readonly slot: number; readonly n: number }[],
  undecided: number,
): SeatBlock[] {
  const blocks: SeatBlock[] = views.map((v) => ({ key: String(v.id), slot: v.slot, n: v.n }));
  if (undecided > 0) {
    blocks.splice(blocks.length < 2 ? blocks.length : blocks.length - 1, 0, { key: "u", slot: -1, n: undecided });
  }
  return blocks;
}

function ReportSeatsSvg({
  blocks,
  className = "ar-lr-hemi",
}: {
  readonly blocks: readonly SeatBlock[];
  readonly className?: string;
}): ReactNode {
  const total = blocks.reduce((s, b) => s + b.n, 0);
  if (total <= 0) return null;
  const h = hemicycle(total);
  const r = h.r.toFixed(1);
  const dots: ReactNode[] = [];
  let at = 0;
  for (const b of blocks) {
    for (let k = 0; k < b.n && at < h.seats.length; k++, at++) {
      const s = h.seats[at];
      if (!s) break;
      dots.push(<circle key={at} className={slotCls(b.slot)} cx={s.x.toFixed(1)} cy={s.y.toFixed(1)} r={r} />);
    }
  }
  return (
    <svg className={className} viewBox={`0 0 ${h.w} ${h.h}`} aria-hidden="true">
      {dots}
    </svg>
  );
}

function ReportStrip({ blocks }: { readonly blocks: readonly SeatBlock[] }): ReactNode {
  const total = blocks.reduce((s, b) => s + b.n, 0);
  if (total <= 0) return null;
  return (
    <span className="ar-lr-strip" aria-hidden="true">
      {blocks.map((b) => (b.n > 0 ? <i key={b.key} className={slotCls(b.slot)} style={{ flexGrow: b.n }} /> : null))}
    </span>
  );
}

function audioJumpFor(w: Archive, eventRef: string, inChan: string, at: number): { readonly href: string; readonly label: string } | null {
  for (const b of w.blocks.values()) {
    if (b.kind !== "audio" || !b.may.see || !b.take) continue;
    const tp = w.tapes.get(b.take);
    if (!tp || tp.event !== eventRef) continue;
    const dur = Math.max(tp.dur, b.dur);
    if (dur <= 0) continue;
    if (at < tp.at - 300_000 || at > tp.at + dur + 300_000) continue;
    const offsetMs = Math.max(0, Math.min(dur, at - tp.at));
    const chanId = inChan || b.in[0]?.chan || "";
    const base = blockHrefOf(w, b.id, chanId || undefined);
    return { href: `${base}?t=${Math.floor(offsetMs / 1000)}`, label: clock(offsetMs) };
  }
  return null;
}

function QuoteSlip({
  quote,
  tz,
  who,
  jump,
  t,
}: {
  readonly quote: LivePackQuote;
  readonly tz: string | undefined;
  readonly who: string;
  readonly jump: { readonly href: string; readonly label: string } | null;
  readonly t: T;
}): ReactNode {
  return (
    <li className="ar-lr-slip">
      <p dir="auto">{quote.text}</p>
      <div className="ar-lr-by">
        <span>
          {who} · {fmt.clock(quote.at, tz)}
        </span>
        {jump ? (
          <a className="ar-lr-jump" href={jump.href}>
            ▸ {jump.label}
          </a>
        ) : null}
        <span className="ar-lr-ups" title={t("{n} likes", { n: quote.ups })}>
          <ThumbsUp size={14} aria-hidden="true" />
          {quote.ups}
        </span>
      </div>
    </li>
  );
}

/** Card face drawn on an Event Wall (`wide: true`, 2:1) or `SpaceRow` (`wide: false`, 1:1) for a `report` block. */
export function ReportWallFace({
  b,
  c,
  wide,
  rep,
  t,
}: {
  readonly b: Block;
  readonly c: Chan | undefined;
  readonly wide: boolean;
  readonly rep: ArcLiveReport | undefined;
  readonly t: T;
}): ReactNode {
  if (!rep) {
    return (
      <span className="ar-wc-box tx min">
        <span className="ar-wc-kd">{t("Live")}</span>
        <b>{nameOf(b, c, t)}</b>
      </span>
    );
  }
  const blocks = seatBlocksOf(rep.views, rep.undecided);
  if (!wide) {
    return (
      <span className="ar-wc-box lr mini">
        <span className="ar-wc-kd">{t("Live")}</span>
        <span className="ar-lr-cell-hemi">{blocks.length > 0 ? <ReportSeatsSvg blocks={blocks} /> : null}</span>
        <span className="ar-lr-cell-stat">{t("{people} people · {says}", { people: rep.people, says: rep.says })}</span>
      </span>
    );
  }
  const quote = rep.agree || b.body || rep.views[0]?.say || "";
  return (
    <span className="ar-wc-box lr">
      <span className="ar-lr-card-top">
        <span className="ar-wc-kd">{t("Live")}</span>
        <span className="ar-lr-card-stat">{t("{people} people · {says} thoughts", { people: rep.people, says: rep.says })}</span>
      </span>
      {quote ? (
        <span className={rep.agree ? "ar-lr-card-q kai" : "ar-lr-card-q"} dir="auto">
          {rep.agree ? `「${rep.agree}」` : quote}
        </span>
      ) : null}
      {blocks.length > 0 ? <ReportStrip blocks={blocks} /> : null}
    </span>
  );
}

const VIEW_QUOTES_INITIAL = 3;
const LOOSE_QUOTES_INITIAL = 4;

/** Full clean Live discussion report drawn on the soft left stage of `BlockPage`. */
export function LiveReportView({
  b,
  w,
  inChan,
  names,
  t,
}: {
  readonly b: Block;
  readonly w: Archive;
  readonly inChan: string;
  readonly names: Names;
  readonly t: T;
}): ReactNode {
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({});
  const rep = b.report ? w.reports?.get(b.report) : undefined;
  if (!rep) return <div className="ar-text big">{b.body || b.title}</div>;

  const toggle = (key: string): void => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const pack = rep.pack;
  if (!pack) {
    const blocks = seatBlocksOf(rep.views, rep.undecided);
    const most = Math.max(1, ...rep.views.map((v) => v.n));
    return (
      <article className="ar-lr">
        {blocks.length > 0 && rep.people >= 8 ? (
          <div className="ar-lr-top">
            <ReportSeatsSvg blocks={blocks} />
            <p className="ar-lr-meta">{t("{people} participated · {says} thoughts", { people: rep.people, says: rep.says })}</p>
          </div>
        ) : (
          <p className="ar-lr-meta">{t("{people} participated · {says} thoughts", { people: rep.people, says: rep.says })}</p>
        )}
        {rep.agree ? (
          <section className="ar-lr-sec">
            <div className="ar-lr-lab">{t("Consensus")}</div>
            <div className="ar-lr-slip">
              <p dir="auto">{rep.agree}</p>
            </div>
          </section>
        ) : null}
        {rep.views.map((v) => (
          <section key={v.id} className={`ar-lr-view ${slotCls(v.slot)}`}>
            <i className="ar-lr-len" style={{ width: `${Math.max(6, Math.round((v.n / most) * 100))}%` }} />
            <div className="ar-lr-vh">
              <h3 dir="auto">{v.name}</h3>
              <span>{t("{n} people", { n: v.n })}</span>
            </div>
            {v.say ? (
              <p className="ar-lr-say" dir="auto">
                {v.say}
              </p>
            ) : null}
          </section>
        ))}
        <p className="ar-lr-sync">{t("Syncing quotes to this device…")}</p>
      </article>
    );
  }

  const tz = pack.event.tz;
  const openQuotes = pack.quotes.filter((q) => !rep.hiddenIds.has(q.id));
  const quotesById = new Map(openQuotes.map((q) => [q.id, q]));
  const renderSlip = (q: LivePackQuote): ReactNode => (
    <QuoteSlip
      key={q.id}
      quote={q}
      tz={tz}
      who={q.anon ? t("Anonymous") : names.of(q.by)}
      jump={audioJumpFor(w, rep.event, inChan, q.at)}
      t={t}
    />
  );

  if (pack.views.length === 0) {
    const ordered = pack.looseIds.map((id) => quotesById.get(id)).filter((q): q is LivePackQuote => q !== undefined);
    return (
      <article className="ar-lr">
        <p className="ar-lr-meta">{t("{people} participated · {says} thoughts", { people: pack.people, says: openQuotes.length })}</p>
        <ul className="ar-lr-feed">{ordered.map(renderSlip)}</ul>
      </article>
    );
  }

  const blocks = seatBlocksOf(pack.views, pack.undecided);
  const most = Math.max(1, ...pack.views.map((v) => v.n));
  const agreeQuote = pack.agreeId ? quotesById.get(pack.agreeId) : undefined;
  const looseQuotes = pack.looseIds.map((id) => quotesById.get(id)).filter((q): q is LivePackQuote => q !== undefined);
  const looseKey = `${b.id}:loose`;
  const looseOpen = !!expanded[looseKey];
  const shownLoose = looseOpen ? looseQuotes : looseQuotes.slice(0, LOOSE_QUOTES_INITIAL);

  return (
    <article className="ar-lr">
      <div className="ar-lr-top">
        <ReportSeatsSvg blocks={blocks} />
        <p className="ar-lr-meta">{t("{people} participated · {says} thoughts", { people: pack.people, says: openQuotes.length })}</p>
      </div>

      {agreeQuote ? (
        <section className="ar-lr-sec">
          <div className="ar-lr-lab">{t("Consensus")}</div>
          <ul className="ar-lr-feed">{renderSlip(agreeQuote)}</ul>
        </section>
      ) : null}

      {pack.views.map((v) => {
        const viewQuotes = v.quoteIds.map((id) => quotesById.get(id)).filter((q): q is LivePackQuote => q !== undefined);
        const key = `${b.id}:v:${v.id}`;
        const open = !!expanded[key];
        const shown = open ? viewQuotes : viewQuotes.slice(0, VIEW_QUOTES_INITIAL);
        const rest = viewQuotes.length - VIEW_QUOTES_INITIAL;
        return (
          <section key={v.id} className={`ar-lr-view ${slotCls(v.slot)}`}>
            <i className="ar-lr-len" style={{ width: `${Math.max(6, Math.round((v.n / most) * 100))}%` }} />
            <div className="ar-lr-vh">
              <h3 dir="auto">{v.name}</h3>
              <span>{t("{n} people", { n: v.n })}</span>
            </div>
            {v.say ? (
              <p className="ar-lr-say" dir="auto">
                {v.say}
              </p>
            ) : null}
            {shown.length > 0 ? <ul className="ar-lr-feed">{shown.map(renderSlip)}</ul> : null}
            {rest > 0 ? (
              <button type="button" className="ar-lr-more" onClick={() => toggle(key)}>
                {open ? t("Show Less") : t("{n} more thoughts", { n: rest })}
              </button>
            ) : null}
          </section>
        );
      })}

      {looseQuotes.length > 0 ? (
        <section className="ar-lr-sec">
          <div className="ar-lr-lab">{t("Other Thoughts · {n}", { n: looseQuotes.length })}</div>
          <ul className="ar-lr-feed">{shownLoose.map(renderSlip)}</ul>
          {looseQuotes.length > LOOSE_QUOTES_INITIAL ? (
            <button type="button" className="ar-lr-more" onClick={() => toggle(looseKey)}>
              {looseOpen ? t("Show Less") : t("{n} more thoughts", { n: looseQuotes.length - LOOSE_QUOTES_INITIAL })}
            </button>
          ) : null}
        </section>
      ) : null}
    </article>
  );
}
