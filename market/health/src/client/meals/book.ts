import type { Meal } from "../lib/health/db/meals.ts";

export interface MealBook {
  read(from?: string): Promise<Meal[]>;
  last(): Promise<string | null>;
  leaveOut(keys: string[], out: boolean): Promise<void>;
}

interface MealDb {
  meals(a: { from?: string }): Promise<Meal[]>;
  lastMeal(): Promise<string | null>;
  leaveMealOut(a: { keys: string[]; out: boolean }): Promise<unknown>;
}

export function mealBook(db: () => MealDb): MealBook {
  return {
    read: (from) => db().meals(from === undefined ? {} : { from }),
    last: () => db().lastMeal(),
    leaveOut: async (keys, out) => void (await db().leaveMealOut({ keys, out })),
  };
}
