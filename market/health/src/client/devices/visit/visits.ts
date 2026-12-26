import { localToday } from "../../day.ts";
import type { Kind } from "../registry.tsx";

export const visitDay = (at: number, now: number): string => localToday(Math.min(at, now));

export type Visits = Record<Kind, number[]>;

export type Stamped = Partial<Record<Kind, number>>;
