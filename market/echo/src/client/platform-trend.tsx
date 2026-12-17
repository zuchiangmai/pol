import { fmt } from "@pol/ui/helpers";
import { useEffect, useRef, useState } from "react";
import type { EchoAccountSummary, EchoContentItem } from "../model.ts";
import type { DayTotal } from "./lib/daily.ts";
import { platformName } from "./lib/ev.ts";
import type { T } from "./page.tsx";
import type { EchoMetricTab } from "./store.ts";

const priority = ["x", "ins", "wx"];
const name = (pf: string, t: T) => (pf === "x" ? "X" : platformName(pf, t));
const date = (at: number) => new Date(at).toISOString().slice(5, 10).replace("-", "/");
const number = (n: number | undefined) => (n === undefined ? "—" : fmt.number(n));

export function platformList(accounts: readonly EchoAccountSummary[], posts: readonly EchoContentItem[]) {
  const set = new Set([...accounts, ...posts].map((a) => a.pf));
  return [...priority.filter((p) => set.has(p)), ...[...set].filter((p) => !priority.includes(p)).sort()];
}

export function PlatformPicker({
  platforms,
  accounts,
  pf,
  selection,
  choose,
  t,
}: {
  readonly platforms: readonly string[];
  readonly accounts: readonly EchoAccountSummary[];
  readonly pf: string;
  readonly selection: string;
  readonly choose: (value: string) => void;
  readonly t: T;
}) {
  return (
    <div className="ec-platform-row">
      <div className="ec-platforms">
        {["all", ...platforms].map((id) => (
          <button key={id} type="button" className="ec-chip ec-platform" aria-pressed={pf === id} data-pf={id} onClick={() => choose(id)}>
            {id === "all" ? (
              t("All Platforms")
            ) : (
              <>
                <i className="ec-series-dot" />
                {name(id, t)}
              </>
            )}
          </button>
        ))}
      </div>
      <select
        className="ec-account-select"
        aria-label={t("Switch Account")}
        value={selection}
        onChange={(e) => choose(e.currentTarget.value)}
      >
        <option value="all">
          {t("All Accounts")} ({accounts.length})
        </option>
        {platforms.map((id) => {
          const group = accounts.filter((a) => a.pf === id);
          return (
            <optgroup key={id} label={name(id, t)}>
              <option value={id}>
                {name(id, t)} · {t("All Accounts")} ({group.length})
              </option>
              {group.map((a) => (
                <option key={a.key} value={a.key}>
                  {name(id, t)} · @{a.handle}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
    </div>
  );
}

function axis(peak: number) {
  const rough = Math.max(1, peak / 4);
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = Math.ceil(rough / unit) * unit;
  return Array.from({ length: Math.max(1, Math.ceil(peak / step)) + 1 }, (_, i) => i * step).reverse();
}

function split(day: DayTotal, platforms: readonly string[], t: T) {
  return platforms
    .filter((id) => day.parts.has(id))
    .map((id) => (
      <span className="ec-series-item" key={id} data-pf={id}>
        <i className="ec-series-dot" />
        {name(id, t)} <strong>{number(day.parts.get(id))}</strong>
      </span>
    ));
}

export function DayBars({
  bins,
  platforms,
  activeTab,
  increments,
  setGrowth,
  t,
  onOpen,
}: {
  readonly bins: readonly DayTotal[];
  readonly platforms: readonly string[];
  readonly activeTab: EchoMetricTab;
  readonly increments: boolean;
  readonly setGrowth: (on: boolean) => void;
  readonly t: T;
  readonly onOpen: (key: string, list: readonly EchoContentItem[]) => void;
}) {
  const [index, select] = useState(() =>
    Math.max(
      0,
      bins.findLastIndex((b) => b.entries.length > 0),
    ),
  );
  const [expanded, expand] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const current = bins[index];
  const prev = bins[index - 1];
  useEffect(() => {
    const el = scroll.current;
    if (!el || !current) return;
    const bar = el.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!bar) return;
    if (bar.offsetLeft < el.scrollLeft) el.scrollLeft = bar.offsetLeft;
    else if (bar.offsetLeft + bar.offsetWidth > el.scrollLeft + el.clientWidth)
      el.scrollLeft = bar.offsetLeft + bar.offsetWidth - el.clientWidth;
  }, [current]);
  if (!current) return null;
  const delta =
    prev?.total !== undefined && current.total !== undefined && !prev.partial && !current.partial ? current.total - prev.total : undefined;
  const totals = platforms.map((pf) => ({
    pf,
    value: bins.reduce<number | undefined>((n, b) => (b.parts.has(pf) ? (n ?? 0) + (b.parts.get(pf) ?? 0) : n), undefined),
  }));
  const peak = bins.reduce((max, b) => Math.max(max, b.total ?? 0), 0);
  const ticks = axis(peak);
  const high = ticks[0] ?? 1;
  const last = bins.length - 1;
  const every = bins.length <= 7 ? 1 : Math.ceil(Math.min(bins.length, 30) / 6);
  const partial = bins.some((b) => b.partial);
  const empty = bins.every((b) => b.total === undefined);
  const move = (i: number) => {
    select(i);
    expand(false);
  };
  return (
    <>
      <div className="ec-day-head">
        {activeTab === "views" ? (
          <div className="ec-seg ec-day-modes">
            {[false, true].map((on) => (
              <button
                key={String(on)}
                type="button"
                className={`ec-seg-btn${increments === on ? " on" : ""}`}
                aria-pressed={increments === on}
                onClick={() => setGrowth(on)}
              >
                {on ? t("Daily increase") : t("By publish date")}
              </button>
            ))}
          </div>
        ) : (
          <strong>{activeTab === "feedback" ? t("Comments") : t("By publish date")}</strong>
        )}
        <div className="ec-day-legend">
          {totals.map(({ pf, value }) => (
            <span key={pf} data-pf={pf} className="ec-series-item">
              <i className="ec-series-dot" />
              {name(pf, t)} <strong>{number(value)}</strong>
            </span>
          ))}
          {partial && !empty ? <span className="ec-muted">* {t("Partial data")}</span> : null}
        </div>
      </div>
      <div className="ec-day-chart">
        <div className="ec-day-axis" aria-hidden="true">
          {ticks.map((v) => (
            <span key={v}>{number(v)}</span>
          ))}
        </div>
        <div ref={scroll} className="ec-day-scroll">
          <div className="ec-day-plot" style={{ minWidth: bins.length > 30 ? bins.length * 20 : undefined }}>
            {ticks.map((v) => (
              <i className="ec-day-line" key={v} style={{ bottom: `${(100 * v) / high}%` }} />
            ))}
            {bins.map((day, i) => {
              const selected = index === i;
              const label = i === last || (i % every === 0 && last - i >= every * 0.7);
              const breakdown = platforms
                .filter((id) => day.parts.has(id))
                .map((id) => `${name(id, t)} ${number(day.parts.get(id))}`)
                .join(", ");
              return (
                <button
                  key={day.at}
                  type="button"
                  className="ec-day"
                  aria-pressed={selected}
                  aria-label={[
                    new Date(day.at).toISOString().slice(0, 10),
                    day.total === undefined ? t("No reading") : number(day.total),
                    breakdown,
                    day.partial ? t("Partial data") : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => move(i)}
                  onPointerEnter={(ev) => {
                    if (ev.pointerType === "mouse" && !expanded) select(i);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                    e.preventDefault();
                    const next = Math.max(0, Math.min(last, i + (e.key === "ArrowRight" ? 1 : -1)));
                    move(next);
                    scroll.current?.querySelectorAll<HTMLButtonElement>(".ec-day")[next]?.focus({ preventScroll: true });
                  }}
                >
                  <span className="ec-day-stack">
                    {platforms.map((id) => {
                      const value = day.parts.get(id);
                      return value === undefined ? null : (
                        <i
                          className="ec-day-part"
                          data-pf={id}
                          key={id}
                          data-value={value}
                          style={{ height: `${(value / high) * 100}%` }}
                        />
                      );
                    })}
                    {day.total === undefined && !empty ? <span className="ec-day-gap">—</span> : null}
                    {selected && day.total !== undefined ? (
                      <strong className="ec-day-number" style={{ bottom: `${(day.total / high) * 100}%` }}>
                        {number(day.total)}
                        {day.partial ? "*" : ""}
                      </strong>
                    ) : null}
                  </span>
                  {label ? (
                    <span className="ec-day-date" data-minor={i !== last && (i / every) % 2 === 1}>
                      {date(day.at)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
        {empty ? <div className="ec-day-empty">{increments ? t("No consecutive readings") : t("No reading")}</div> : null}
      </div>
      <div className="ec-day-summary" aria-live="polite">
        <div className="ec-day-paging">
          <button type="button" aria-label={t("Previous day")} disabled={!index} onClick={() => move(index - 1)}>
            ‹
          </button>
          <strong>{date(current.at)}</strong>
          <button type="button" aria-label={t("Next day")} disabled={index === last} onClick={() => move(index + 1)}>
            ›
          </button>
        </div>
        <span>
          {increments ? t("New views") : t("Daily total")}{" "}
          <strong>
            {number(current.total)}
            {current.partial && current.total !== undefined ? "*" : ""}
          </strong>
        </span>
        {delta !== undefined ? (
          <span>
            {t("Compared with yesterday")} {delta > 0 ? "+" : ""}
            {number(delta)}
          </span>
        ) : null}
        {platforms.length > 1 ? split(current, platforms, t) : null}
        {current.partial ? <span>{current.total === undefined ? t("No reading") : t("Partial data")}</span> : null}
        {current.entries.length ? (
          <button type="button" className="ec-day-open" aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? t("Hide posts") : t("View posts")} {expanded ? "▴" : "▾"}
          </button>
        ) : null}
      </div>
      {expanded
        ? current.entries.map(({ post, value }) => (
            <button
              type="button"
              key={post.key}
              className="ec-day-entry"
              data-pf={post.pf}
              onClick={() =>
                onOpen(
                  post.key,
                  current.entries.map((e) => e.post),
                )
              }
            >
              <i className="ec-series-dot" />
              <span>
                {name(post.pf, t)} · @{post.account}
              </span>
              <span>{post.title || post.url}</span>
              <strong>{number(value)}</strong>
            </button>
          ))
        : null}
    </>
  );
}
