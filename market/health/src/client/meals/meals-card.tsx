import { domain } from "@pol/locale/words";
import { ChevronRight, Utensils } from "lucide-react";
import { useId } from "react";
import { lineOf } from "../lib/health/score/meals.ts";
import { RowButton } from "../parts.tsx";
import { lineText, MealArt, Mix, Names, Rest } from "./meal-parts.tsx";
import type { MealsBoard } from "./meals-data.ts";
import { dayName, mealName, timeText } from "./meals-words.ts";

const t = domain("health");

export function MealsCard({ board, today, go }: { board: MealsBoard; today: string; go: (path: string) => void }) {
  const id = useId();
  const s = board.latest;
  if (!s) return null;
  const line = lineOf(board.list, s, today);
  return (
    <section className="h-sky h-hero h-sl-tap h-meal" aria-labelledby={id}>
      <header>
        <div>
          <h2 id={id}>
            <button type="button" className="h-sl-open" onClick={() => go("health/meals")}>
              {t("Healthy Meals")}
              <ChevronRight aria-hidden="true" />
            </button>
          </h2>
          <span>Healthy Living</span>
        </div>
        <MealArt />
      </header>
      <div className="h-meal-h">
        <p className="h-hero-k">
          {mealName(s, today)} · {timeText(s)}
        </p>
        <Names s={s} />
      </div>
      <Mix items={s.items} />
      <Rest items={s.items} />
      {line ? <p className="h-hero-s">{lineText(line, s)}</p> : null}
    </section>
  );
}

export function MealsRow({ board, today, go }: { board: MealsBoard; today: string; go: (path: string) => void }) {
  return (
    <RowButton
      icon={<Utensils />}
      label={t("Healthy Meals")}
      value={board.last ? t("Last meal {day}", { day: dayName(board.last, today) }) : undefined}
      onClick={() => go("health/meals")}
    />
  );
}
