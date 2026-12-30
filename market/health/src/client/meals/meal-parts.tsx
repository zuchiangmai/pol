import { domain, fmt } from "@pol/locale/words";
import type { CSSProperties } from "react";
import type { MealItem } from "../lib/health/db/meals.ts";
import type { Nutrient } from "../lib/health/metrics/diet.ts";
import { type Line, type Shares, type Sitting, sharesOf, totalOf } from "../lib/health/score/meals.ts";
import { amount, dishName, dishNames, moreText, nutrientName, nutrientUnit, percents } from "./meals-words.ts";

const t = domain("health");

const MACROS = ["protein", "carbs", "fat"] as const;
const REST = ["fiber", "sugar", "sodium"] as const;

export const MealArt = () => (
  <svg className="h-scene-art" viewBox="0 0 132 104" aria-hidden="true" focusable="false">
    <rect x="44" y="8" width="62" height="50" rx="8" fill="#a9d8ea" stroke="#d9b680" strokeWidth="2.5" />
    <circle cx="91" cy="24" r="8" fill="#ffc93c" />
    <path d="M46 47c10-9 18-10 27-4 8-8 20-9 31-1v8a6 6 0 0 1-6 6H52a6 6 0 0 1-6-6z" fill="#9cc98b" />
    <path d="M75 9v48" stroke="#d9b680" strokeWidth="2" />
    <path d="M30 60c3-8 10-9 13-7 1-7 11-9 15-3 4-5 13-3 13 3 4-2 8 1 9 7z" fill="#6aa84f" />
    <circle cx="45" cy="56" r="5.5" fill="#e2683c" />
    <circle cx="59" cy="54.5" r="5" fill="#f2b63d" />
    <path d="M66 60c0-6 5-9 10-8 1 4 0 7-2 8z" fill="#3f8551" />
    <path d="M24 60h62c0 14-10 23-31 23s-31-9-31-23z" fill="#fffdf8" />
    <path d="M24 60h62c0 3-.5 5.500-1.300 8H25.300c-.8-2.500-1.300-5-1.300-8z" fill="#e9dcc2" />
    <path d="M96 62h20v13a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8z" fill="#fff7e6" />
    <path d="M96 62h20v5H96z" fill="#f7a93b" />
    <path d="M108 62l5-14" stroke="#d9b680" strokeWidth="2.500" strokeLinecap="round" />
    <rect x="10" y="83" width="114" height="8" rx="4" fill="#c79a5f" />
    <rect x="20" y="91" width="6" height="11" rx="2.500" fill="#a47c47" />
    <rect x="108" y="91" width="6" height="11" rx="2.500" fill="#a47c47" />
  </svg>
);

const grow = (v: number): CSSProperties => ({ flexGrow: v });

export function MixBar({ shares, part }: { shares: Shares; part?: number }) {
  return (
    <span className="h-mix-b" aria-hidden="true" style={part === undefined ? undefined : { inlineSize: `${part * 100}%` }}>
      {MACROS.map((n) => (shares[n] > 0 ? <span key={n} data-n={n} style={grow(shares[n])} /> : null))}
    </span>
  );
}

function Amount({ items, n }: { items: readonly MealItem[]; n: Nutrient }) {
  const total = totalOf(items, n);
  if (!total) return <b>{t("Unknown")}</b>;
  return (
    <>
      {total.partial ? <small>{t("at least")}</small> : null}
      <b>
        {amount(total.value)} <small>{nutrientUnit(n)}</small>
      </b>
    </>
  );
}

const lacking = (items: readonly MealItem[], of: readonly Nutrient[]): MealItem[] =>
  items.filter((i) => of.some((n) => i.per[n] === undefined));

export function Mix({ items }: { items: readonly MealItem[] }) {
  const shares = sharesOf(items);
  const pct = shares && percents(MACROS.map((n) => shares[n]));
  const without = lacking(items, MACROS);
  if (without.length === items.length && MACROS.every((n) => !totalOf(items, n)))
    return <p className="h-meal-q">{t("The canteen has no nutrition data for this meal.")}</p>;
  return (
    <div className="h-mix">
      {shares ? <MixBar shares={shares} /> : null}
      <dl>
        {MACROS.map((n, i) => (
          <div key={n} data-n={n}>
            <dt>{nutrientName(n)}</dt>
            <dd>
              <Amount items={items} n={n} />
              {pct ? <span> {pct[i]}%</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      {without.length ? <p className="h-meal-q">{t("No nutrition data for {dish}", { dish: fmt.list(without.map(dishName)) })}</p> : null}
    </div>
  );
}

export function Rest({ items }: { items: readonly MealItem[] }) {
  if (REST.every((n) => !totalOf(items, n))) return null;
  return (
    <dl className="h-meal-r">
      {REST.map((n) => (
        <div key={n}>
          <dt>{nutrientName(n)}</dt>
          <dd>
            <Amount items={items} n={n} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export const Names = ({ s }: { s: Sitting }) => <p className="h-meal-d">{dishNames(s.items)}</p>;

export function lineText(line: Line, s: Sitting): string {
  if (line.kind === "nutrient") return moreText(line.nutrient, line.more, s.period);
  const dish = dishName(line.item);
  return line.nth === 1
    ? t("{dish}: first time in 30 days", { dish })
    : t("{dish}: {n, plural, other {# times}} in 30 days", { dish, n: line.nth });
}
