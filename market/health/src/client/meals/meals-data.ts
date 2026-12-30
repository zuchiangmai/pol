import { type RefObject, useEffect, useState } from "react";
import { localToday, useToday } from "../day.ts";
import { type Sitting, sittingsOf, USUAL_DAYS } from "../lib/health/score/meals.ts";
import { addDays } from "../lib/health/score/sleep/clock.ts";
import type { MealBook } from "./book.ts";

export interface MealsBoard {
  list: Sitting[];
  latest: Sitting | null;
  last: string | null;
}

const SHOWN_DAYS = 30;

export const latestOf = (list: readonly Sitting[]): Sitting | null => list.find((s) => !s.out) ?? null;

export function useMealsBoard(
  meals: MealBook,
  stamp: number,
  on: boolean,
  kept?: RefObject<MealsBoard | null>,
): { board: MealsBoard | undefined; failed: boolean; today: string } {
  const [board, setBoard] = useState<MealsBoard | undefined>(kept?.current ?? undefined);
  const [failed, setFailed] = useState(false);
  const today = localToday(useToday());
  // biome-ignore lint/correctness/useExhaustiveDependencies: stamp is how a refresh asks for a new reading
  useEffect(() => {
    if (!on) return;
    let live = true;
    void (async () => {
      const list = sittingsOf(await meals.read(addDays(today, -SHOWN_DAYS - USUAL_DAYS)));
      const latest = latestOf(list);
      const near = latest && latest.day >= addDays(today, -SHOWN_DAYS) ? latest : null;
      const next: MealsBoard = { list, latest: near, last: near ? near.day : (list[0]?.day ?? (await meals.last())) };
      if (!live) return;
      if (kept) kept.current = next;
      setBoard(next);
      setFailed(false);
    })().catch(() => {
      if (live) setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [meals, today, on, stamp, kept]);
  return { board, failed, today };
}
