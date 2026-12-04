import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useMemo } from "react";
import { type CurateLog, PLACE_MAX } from "../model.ts";
import { Ico, MAP, Mark } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { clock, mapLinks, placeCounts, placeKey, wall } from "./lib/ev.ts";
import { Find, Head } from "./parts.tsx";

export function Places({ k }: { readonly k: Kit }): ReactNode {
  const { t, c, evs } = k;
  const text = k.useStore((s) => s.placeDraft);
  const setText = k.ui.setPlaceDraft;
  const counts = useMemo(() => placeCounts(evs), [evs]);
  const used = (p: string): number => counts.find((x) => x.key === placeKey(p))?.n || 0;
  const more = counts.filter((x) => !c.places.some((p) => placeKey(p) === x.key)).slice(0, 8);
  const add = k.run(async () => {
    const v = text.trim();
    if (!v) return;
    await k.a.addPlace(v);
    setText("");
  });
  const map = (p: string): ReactNode =>
    mapLinks(p).length ? (
      <button type="button" className="cu-b sm ghost" onClick={() => k.open({ kind: "map", place: p })}>
        {MAP}
        {t("Map")}
      </button>
    ) : null;
  return (
    <>
      <Head
        title={t("Places", { $ctx: "Curation section: this city's frequent places" })}
        sub={t("Hosts can choose from these when they create an event.")}
      />
      <div className="cu-card cu-flush">
        {c.places.length ? (
          <ul className="cu-rows cu-pad">
            {c.places.map((p) => (
              <li key={p}>
                <span className="cu-ico">
                  <Ico name="pin" size={19} />
                </span>
                <span className="grow" dir="auto">
                  <b>{p}</b>
                  <span className="m">
                    {used(p) ? t("Used {n, plural, one {# time} other {# times}}", { n: used(p) }) : t("Not used yet")}
                  </span>
                </span>
                {k.renderSlot(
                  "curate.place",
                  k.owner(`place:${c.id}:${p}`, () => ({ sub: p, city: c.id })),
                )}
                {map(p)}
                {k.closed ? null : (
                  <button
                    type="button"
                    className="cu-b sm ghost"
                    aria-label={t("Remove “{place}”", { place: p })}
                    onClick={k.run(() => k.a.removePlace(p))}
                  >
                    <Ico name="x" size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="cu-empty">{t("No usual places yet")}</p>
        )}
        {k.closed ? null : (
          <form
            className="cu-bar cu-add"
            onSubmit={(ev) => {
              ev.preventDefault();
              void add();
            }}
          >
            <input
              className="field grow"
              value={text}
              maxLength={PLACE_MAX}
              placeholder={t("Add Place")}
              aria-label={t("Add Place")}
              onChange={(ev) => setText(ev.target.value)}
            />
            <button type="submit" className="cu-b sm primary" disabled={!text.trim()}>
              <Ico name="plus" size={16} />
              {t("Add", { $ctx: "Button: add a frequent place" })}
            </button>
          </form>
        )}
      </div>
      {more.length ? (
        <div className="cu-card">
          <h3>{t("Places hosts have entered")}</h3>
          <ul className="cu-rows">
            {more.map((x) => (
              <li key={x.key}>
                <span className="grow" dir="auto">
                  <b>{x.name}</b>
                  <span className="m">{t("Entered {n, plural, one {# time} other {# times}}", { n: x.n })}</span>
                </span>
                {map(x.name)}
                {k.closed ? null : (
                  <button type="button" className="cu-b sm" onClick={k.run(() => k.a.addPlace(x.name))}>
                    <Ico name="plus" size={15} />
                    {t("Add")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

const DAY = 86_400_000;
type Kind = CurateLog["kind"];
export function Log({ k, log }: { readonly k: Kit; readonly log: readonly CurateLog[] }): ReactNode {
  const { t, now } = k;
  const f = k.useStore((s) => s.logFilter);
  const setF = k.ui.setLogFilter;
  const q = k.useStore((s) => s.logQuery);
  const setQ = k.ui.setLogQuery;
  const KINDS: Readonly<Record<Kind, string>> = {
    review: t("Reviews", { $ctx: "Record category: approving, declining, and withdrawing events" }),
    place: t("Places", { $ctx: "Record category: frequent places" }),
    trash: t("Deletions and Restorations"),
  };
  const text = (x: CurateLog): string =>
    x.kind === "review"
      ? x.ok
        ? t("approved “{title}”", { title: x.title })
        : x.off
          ? x.why
            ? t("Withdrawn “{title}”: {why}", { title: x.title, why: x.why })
            : t("Withdraw “{title}”", { title: x.title })
          : x.why
            ? t("Declined “{title}”: {why}", { title: x.title, why: x.why })
            : t("Decline “{title}”", { title: x.title })
      : x.kind === "place"
        ? t("Changed the usual places ({n} now)", { n: x.n })
        : x.on
          ? t("deleted “{title}”", { title: x.title })
          : t("restored “{title}”", { title: x.title });
  const needle = q.trim().toLowerCase();
  const found = needle ? log.filter((x) => k.nameOf(x.by).toLowerCase().includes(needle) || text(x).toLowerCase().includes(needle)) : log;
  const kinds = (Object.entries(KINDS) as [Kind, string][])
    .map(([key, label]) => [key, label, found.filter((x) => x.kind === key).length] as const)
    .filter(([, , n]) => n);
  const many = kinds.length > 1;
  const shown = found.filter((x) => !many || f === "all" || x.kind === f);
  const chips = [["all", t("All"), found.length] as const, ...kinds];
  const today = wall(now, "").key;
  const yesterday = wall(now - DAY, "").key;
  const rows: ReactNode[] = [];
  let lastDay = "";
  for (const x of shown) {
    const w = wall(x.at, "");
    const d = w.key === today ? t("Today") : w.key === yesterday ? t("Yesterday") : fmt.date(x.at);
    if (d !== lastDay) {
      rows.push(
        <li key={`d:${w.key}`} className="cu-logday">
          {d}
        </li>,
      );
      lastDay = d;
    }
    rows.push(
      <li key={x.id}>
        <span className="cu-logtime">{clock(w)}</span>
        <Mark id={x.by} size={28} />
        <span className="grow">
          <b>{k.nameOf(x.by)}</b>
          <span className="m cu-wrap" dir="auto">
            {text(x)}
          </span>
        </span>
        {many && f === "all" ? <i className="cu-tag">{KINDS[x.kind]}</i> : null}
        <span className="cu-ok" role="img" title={t("Signature verified")} aria-label={t("Signature verified")}>
          <Ico name="check" size={16} />
        </span>
      </li>,
    );
  }
  return (
    <>
      <Head
        title={t("Records", { $ctx: "Curation section: records signed with curation authority" })}
        sub={many || !found.length ? null : t("{n, plural, one {# record} other {# records}}", { n: found.length })}
      >
        {log.length ? <Find t={t} q={q} setQ={setQ} label={t("Search records")} /> : null}
      </Head>
      {many ? (
        <div className="cu-chips">
          {chips.map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              className={`cu-chip${f === key ? " on" : ""}`}
              aria-pressed={f === key}
              onClick={() => setF(key)}
            >
              {label}
              <i>{fmt.number(n)}</i>
            </button>
          ))}
        </div>
      ) : null}
      {shown.length ? (
        <div className="cu-card cu-flush">
          <ul className="cu-rows cu-pad cu-log">{rows}</ul>
        </div>
      ) : (
        <p className="cu-empty">{needle ? t("No matching records") : t("No records yet")}</p>
      )}
    </>
  );
}
