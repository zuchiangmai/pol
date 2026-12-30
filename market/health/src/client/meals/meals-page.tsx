import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, MessageCircle, Minus } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Section, Stat } from "../board/sleep-page.tsx";
import { BoneCard, Placeholder } from "../bones.tsx";
import { localToday, useToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import { NUTRIENTS, type Nutrient } from "../lib/health/metrics/diet.ts";
import {
  amountsOf,
  dishesOf,
  dishShares,
  type Figure,
  keyFigures,
  type Sitting,
  sharesOf,
  sittingsOf,
  timesOf,
  totalOf,
  USUAL_DAYS,
  usualOf,
} from "../lib/health/score/meals.ts";
import { addDays } from "../lib/health/score/sleep/clock.ts";
import { Failed, TopBar } from "../parts.tsx";
import { CanteenLine, NoMeals } from "./canteen-page.tsx";
import { Mix, MixBar, Names, Rest } from "./meal-parts.tsx";
import { AmountRows, rangeText, TimeRows, UsualTrack } from "./meals-charts.tsx";
import { latestOf } from "./meals-data.ts";
import { mealsData } from "./meals-summary.ts";
import {
  amount,
  dateName,
  dayName,
  dishName,
  dishNames,
  mealName,
  nutrientName,
  nutrientUnit,
  percents,
  periodName,
  portionText,
  timeText,
  usualName,
} from "./meals-words.ts";

const t = domain("health");

const RANGES = [7, 30, 90, 365] as const;
type Range = (typeof RANGES)[number];
const PICKS = NUTRIENTS.filter((n) => n !== "energy");
const COMPARED = ["protein", "fiber", "sugar", "sodium"] as const;
const LISTED = 8;
const DISHES = 8;
const LEAST = 3;
const WIDE = 880;

function rangeName(r: Range): string {
  switch (r) {
    case 7:
      return t("7 days");
    case 30:
      return t("30 days");
    case 90:
      return t("90 days");
    default:
      return t("1 year");
  }
}

function Change({ f, period }: { f: Figure; period: string }) {
  if (!f.change) return null;
  const { by, same } = f.change;
  return (
    <span className="h-slp-chg">
      {same ? <Minus aria-hidden="true" /> : by > 0 ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
      {same
        ? t("Same as previous {period}", { period })
        : by > 0
          ? t("{change} more than previous {period}", { change: `${amount(by)} ${nutrientUnit(f.nutrient)}`, period })
          : t("{change} less than previous {period}", { change: `${amount(-by)} ${nutrientUnit(f.nutrient)}`, period })}
    </span>
  );
}

function ThisMeal({ s, today, older, newer }: { s: Sitting; today: string; older: (() => void) | null; newer: (() => void) | null }) {
  const id = useId();
  const energy = totalOf(s.items, "energy");
  return (
    <section className="h-sky h-hero h-meal h-meal-p" aria-labelledby={id}>
      <div className="h-meal-n">
        <h2 id={id} className="h-hero-k" aria-live="polite">
          {mealName(s, today)} · {timeText(s)}
        </h2>
        {older || newer ? (
          <div>
            <Button variant="ghost" aria-label={t("Previous meal")} disabled={!older} onClick={older ?? undefined}>
              <ChevronLeft />
            </Button>
            <Button variant="ghost" aria-label={t("Next meal")} disabled={!newer} onClick={newer ?? undefined}>
              <ChevronRight />
            </Button>
          </div>
        ) : null}
      </div>
      <Names s={s} />
      {s.out ? <p className="h-meal-q">{t("Left out of every average and range.")}</p> : null}
      <Mix items={s.items} />
      <Rest items={s.items} />
      {energy ? (
        <p className="h-meal-e">
          <span>{t("Energy")}</span>
          <span>
            {energy.partial ? `${t("at least")} ` : ""}
            {amount(energy.value)} kcal
          </span>
        </p>
      ) : null}
    </section>
  );
}

function Dishes({ s, leave }: { s: Sitting; leave: (out: boolean) => void }) {
  const parts = dishShares(s.items);
  return (
    <Section title={t("Dishes in this meal")}>
      <ul className="h-meal-l">
        {s.items.map((item, at) => {
          const shares = sharesOf([item]);
          const facts = (["protein", "carbs", "fat"] as const).flatMap((n) => {
            const total = totalOf([item], n);
            return total ? [`${nutrientName(n)} ${amount(total.value)} g`] : [];
          });
          const allergens = Array.isArray(item.detail.allergens) ? item.detail.allergens.filter((a) => typeof a === "string") : [];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: one meal can hold the same dish twice
            <li key={at}>
              <p>
                <b>{dishName(item)}</b>
                <small>{portionText(item)}</small>
              </p>
              {shares && parts ? <MixBar shares={shares} part={parts[at]?.part ?? 1} /> : null}
              <small>{facts.length ? facts.join(" · ") : t("No nutrition data")}</small>
              <small>
                {allergens.length ? t("Contains {allergens}", { allergens: allergens.join(", ") }) : t("No allergen information")}
              </small>
            </li>
          );
        })}
      </ul>
      {s.numbers.length ? <p className="h-meal-i">{t("Order {numbers}", { numbers: s.numbers.join(", ") })}</p> : null}
      <button type="button" className="h-meal-o" onClick={() => leave(!s.out)}>
        <span>{s.out ? t("Count this meal again") : t("Don’t count this meal")}</span>
        <small>{s.out ? null : t("For example, if someone else ate it")}</small>
      </button>
    </Section>
  );
}

function Compared({ list, s }: { list: readonly Sitting[]; s: Sitting }) {
  const rows = COMPARED.flatMap((n) => {
    const total = totalOf(s.items, n);
    const usual = usualOf(list, s, n);
    return total && !total.partial && usual ? [{ n, value: total.value, usual }] : [];
  });
  if (!rows.length || s.out) return null;
  return (
    <Section
      title={usualName(s.period)}
      about={t("{n, plural, one {# earlier meal} other {# earlier meals}}", { n: Math.max(...rows.map((r) => r.usual.n)) })}
    >
      <ul className="h-meal-c">
        {rows.map(({ n, value, usual }) => (
          <li key={n}>
            <p>
              <span>{nutrientName(n)}</span>
              <b>
                {amount(value)} <small>{nutrientUnit(n)}</small>
              </b>
              <small>{rangeText(usual, nutrientUnit(n))}</small>
            </p>
            <UsualTrack usual={usual} value={value} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function KeyNumbers({ now, before, range }: { now: readonly Sitting[]; before: readonly Sitting[]; range: Range }) {
  const key = keyFigures(now, before);
  if (!key) return null;
  const pct = key.mix && percents([key.mix.shares.protein, key.mix.shares.carbs, key.mix.shares.fat]);
  const about = t("{meal}, {n, plural, one {# meal} other {# meals}}, middle value", { meal: periodName(key.period), n: key.n });
  return (
    <Section title={t("Key numbers")} about={about}>
      <div className="h-slp-key h-meal-k">
        {key.figures.map((f) => (
          <Stat
            key={f.nutrient}
            label={nutrientName(f.nutrient)}
            {...(f.n < key.n ? { hint: t("{n, plural, one {# meal has data} other {# meals have data}}", { n: f.n }) } : {})}
            change={<Change f={f} period={rangeName(range)} />}
          >
            {amount(f.value)} <small>{nutrientUnit(f.nutrient)}</small>
          </Stat>
        ))}
      </div>
      {key.mix && pct ? (
        <div className="h-meal-m">
          <p>{t("Where the energy came from")}</p>
          <MixBar shares={key.mix.shares} />
          <ul>
            {(["protein", "carbs", "fat"] as const).map((n, i) => (
              <li key={n} data-n={n}>
                {nutrientName(n)} <b>{pct[i]}%</b>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Section>
  );
}

function PerMeal({ list, n, pick, now }: { list: readonly Sitting[]; n: Nutrient; pick: (n: Nutrient) => void; now: string | null }) {
  const rows = amountsOf(list, n);
  return (
    <Section title={t("Amount in each meal")} about={t("One dot per meal")}>
      <fieldset className="h-segctl h-meal-g" aria-label={t("Nutrient")}>
        {PICKS.map((x) => (
          <button key={x} type="button" aria-pressed={x === n} onClick={() => pick(x)}>
            {nutrientName(x)}
          </button>
        ))}
      </fieldset>
      {rows.some((r) => r.points.length) ? (
        <AmountRows rows={rows} n={n} now={now} />
      ) : (
        <p className="h-note">{t("No meal in this period has this figure.")}</p>
      )}
    </Section>
  );
}

function Ordered({ list, today }: { list: readonly Sitting[]; today: string }) {
  const [all, setAll] = useState(false);
  const dishes = dishesOf(list);
  const n = list.filter((s) => !s.out).length;
  return (
    <Section
      title={t("Dishes you ordered")}
      about={t("{n, plural, one {# meal} other {# meals}}, {d, plural, one {# dish} other {# dishes}}", { n, d: dishes.length })}
    >
      <ul className="h-meal-v">
        {(all ? dishes : dishes.slice(0, DISHES)).map((d) => (
          <li key={d.item.dish ?? d.item.name}>
            <span>
              {dishName(d.item)}
              <small>{t("Last {day}", { day: dateName(d.last, today) })}</small>
            </span>
            <b>{t("{n, plural, one {# meal} other {# meals}}", { n: d.n })}</b>
          </li>
        ))}
      </ul>
      {dishes.length > DISHES ? <More all={all} set={setAll} n={dishes.length} /> : null}
    </Section>
  );
}

const More = ({ all, set, n }: { all: boolean; set: (v: boolean) => void; n: number }) => (
  <Button variant="ghost" className="h-meal-a" aria-expanded={all} onClick={() => set(!all)}>
    {all ? t("Show fewer") : t("Show all {n}", { n })}
  </Button>
);

function Every({
  list,
  n,
  today,
  open,
  now,
}: {
  list: readonly Sitting[];
  n: Nutrient;
  today: string;
  open: (s: Sitting) => void;
  now: string | null;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, LISTED);
  const days = [...new Set(shown.map((s) => s.day))];
  return (
    <Section title={t("Every meal")} about={nutrientName(n)}>
      <div className="h-meal-y">
        {days.map((day) => (
          <div key={day}>
            <h3>{dayName(day, today)}</h3>
            <ul>
              {shown
                .filter((s) => s.day === day)
                .map((s) => {
                  const shares = sharesOf(s.items);
                  const total = totalOf(s.items, n);
                  return (
                    <li key={s.key}>
                      <button
                        type="button"
                        aria-current={s.key === now ? "true" : undefined}
                        data-out={s.out ? "" : undefined}
                        onClick={() => open(s)}
                      >
                        <small>{periodName(s.period)}</small>
                        <span>{dishNames(s.items)}</span>
                        {s.out ? <small>{t("Not counted")}</small> : shares ? <MixBar shares={shares} /> : null}
                        <b>
                          {total?.partial ? <small>{t("at least")}</small> : null}
                          {total ? (
                            <>
                              {amount(total.value)} <small>{nutrientUnit(n)}</small>
                            </>
                          ) : (
                            <small>{t("Unknown")}</small>
                          )}
                        </b>
                        <ChevronRight aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
            </ul>
          </div>
        ))}
      </div>
      {list.length > LISTED ? <More all={all} set={setAll} n={list.length} /> : null}
    </Section>
  );
}

function MealsPageView({
  list,
  routeKey,
  today,
  back,
  open,
  leave,
  onAsk,
}: {
  list: readonly Sitting[];
  routeKey: string | null;
  today: string;
  back: () => void;
  open: (s: Sitting) => void;
  leave: (s: Sitting, out: boolean) => void;
  onAsk: (now: Sitting[], before: Sitting[], range: Range) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<{ route: string | null; key: string } | null>(null);
  const [range, setRange] = useState<Range>(() => {
    const last = list[0]?.day;
    return RANGES.find((r) => r >= 30 && last !== undefined && last > addDays(today, -r)) ?? 30;
  });
  const [n, setN] = useState<Nutrient>("protein");
  const wanted = picked?.route === routeKey ? picked.key : routeKey;
  const s = wanted === null ? (latestOf(list) ?? list[0]) : list.find((x) => x.keys.includes(wanted));
  const at = s ? list.indexOf(s) : -1;
  const older = list[at + 1];
  const newer = list[at - 1];
  const pick = (x: Sitting) => setPicked({ route: routeKey, key: x.key });
  const from = addDays(today, -range + 1);
  const now = useMemo(() => list.filter((x) => x.day >= from), [list, from]);
  const before = useMemo(() => {
    const start = addDays(from, -range);
    if ((list.at(-1)?.day ?? from) > addDays(from, -Math.ceil(range / 2))) return [];
    return list.filter((x) => x.day >= start && x.day < from);
  }, [list, from, range]);
  const counted = now.filter((x) => !x.out).length;
  if (!s)
    return (
      <div className="h-notice">
        <p className="h-notice-t">{routeKey === null ? t("No meals yet") : t("This meal can’t be found.")}</p>
        {routeKey === null ? null : <Button onClick={back}>{t("See every meal")}</Button>}
      </div>
    );
  const times = timesOf(now);
  return (
    <div className="h-meals-g" ref={box} data-one={routeKey === null ? undefined : ""}>
      <div className="h-meals-a">
        <ThisMeal s={s} today={today} older={older ? () => pick(older) : null} newer={newer ? () => pick(newer) : null} />
        <Dishes
          s={s}
          leave={(out) => {
            pick(s);
            leave(s, out);
          }}
        />
        <Compared list={list} s={s} />
      </div>
      {routeKey === null && list.length > 1 ? (
        <div className="h-meals-b">
          <div className="h-slp-bar">
            <fieldset className="h-slp-field h-slp-range">
              <legend>{t("Period")}</legend>
              <div className="h-segctl">
                {RANGES.map((r) => (
                  <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>
                    {rangeName(r)}
                  </button>
                ))}
              </div>
            </fieldset>
            {counted ? (
              <Button variant="primary" className="h-slp-ask" onClick={() => onAsk(now, before, range)}>
                <MessageCircle aria-hidden="true" />
                {t("Analyze these meals")}
              </Button>
            ) : null}
          </div>
          {now.length ? null : <p className="h-note">{t("No meals in this period")}</p>}
          <KeyNumbers now={now} before={before} range={range} />
          {counted >= LEAST ? <PerMeal list={now} n={n} pick={setN} now={s.key} /> : null}
          {counted >= LEAST ? <Ordered list={now} today={today} /> : null}
          {counted >= LEAST && times.days.length ? (
            <Section title={t("Order times")} about={t("By payment time")}>
              <TimeRows times={times} by={range > 90 ? "month" : range > 30 ? "week" : "day"} today={today} />
            </Section>
          ) : null}
          {now.length ? (
            <Every list={now} n={n} today={today} now={s.key} open={(x) => ((box.current?.clientWidth ?? 0) >= WIDE ? pick(x) : open(x))} />
          ) : null}
          <p className="h-note">{t("Only meals bought at Healthy Living with your member code are included.")}</p>
        </div>
      ) : null}
    </div>
  );
}

const keyOf = (sub: string): string | null => {
  if (!sub.startsWith("meals/")) return null;
  try {
    return decodeURIComponent(sub.slice("meals/".length));
  } catch {
    return "";
  }
};

export function MealsPage({
  deps,
  sub,
  back,
  go,
  stamp,
  on,
  changed,
}: {
  deps: Pick<Deps, "meals" | "draft" | "shell" | "canteen">;
  sub: string;
  back: () => void;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
  changed: () => void;
}) {
  const [list, setList] = useState<Sitting[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const today = localToday(useToday());
  const { meals, canteen } = deps;
  const routeKey = keyOf(sub);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stamp and tick are how a refresh asks for a new reading
  useEffect(() => {
    if (!on) return;
    let live = true;
    void meals.read(addDays(today, -2 * 365 - USUAL_DAYS)).then(
      (all) => {
        if (!live) return;
        setList(sittingsOf(all));
        setFailed(false);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [meals, today, on, stamp, tick]);
  const toAll = () => go("health/meals");
  return (
    <div className="h-page h-meals">
      <TopBar title={routeKey === null ? t("Healthy Meals") : t("Meal")} back="page" onBack={routeKey === null ? back : toAll} />
      {failed ? <Failed title={t("Can’t read the data.")} retry={() => setTick((x) => x + 1)} /> : null}
      {canteen && list?.length && routeKey === null ? <CanteenLine canteen={canteen} go={go} changed={changed} /> : null}
      {canteen && list && !list.length && routeKey === null ? (
        <NoMeals canteen={canteen} go={go} changed={changed} />
      ) : list ? (
        <MealsPageView
          list={list}
          routeKey={routeKey}
          today={today}
          back={toAll}
          open={(s) => go(`health/meals/${encodeURIComponent(s.key)}`)}
          leave={(s, out) =>
            void meals.leaveOut(s.keys, out).then(
              () => setTick((x) => x + 1),
              () => deps.shell.toast(t("Couldn’t save. Try again."), true),
            )
          }
          onAsk={(now, before, range) => {
            deps.draft.put({
              text: t("Explain my canteen meals for this period."),
              data: { label: t("Meals, {range}", { range: rangeName(range) }), text: mealsData(now, before, range) },
            });
            go("health/chat/new");
          }}
        />
      ) : failed ? null : (
        <Placeholder shape="bowl">
          <BoneCard h={300} />
          <BoneCard h={220} />
        </Placeholder>
      )}
    </div>
  );
}
