import { domain } from "@pol/locale/words";
import type { RoomNight } from "../lib/health/score/room/report.ts";
import { isRecent } from "./greeting-when.ts";
import { dayText } from "./room-words.ts";

const t = domain("health");

const SLACK_MS = 15 * 60_000;

export interface Told {
  now: number;
  from: number;
  past: boolean;
}

export function headingOf(n: RoomNight, { now, from, past }: Told): string {
  if (n.kind === "nap") return t("Nap");
  if (n.kind === "night") return !past && isRecent(n, now) ? t("Last night") : dayText(n.day);
  if (n.window.start - from >= SLACK_MS) return t("Last 24 hours");
  return past ? t("This stay") : t("Since you checked in");
}

export function leadOf(n: RoomNight, told: Told & { morning: boolean }): string {
  if (n.kind !== "night") return headingOf(n, told);
  if (!n.sleep) return t("No sleep record for this night");
  const asleep = n.sleep.asleepMs !== null;
  if (told.morning && !told.past && isRecent(n, told.now))
    return asleep ? t("Good morning. Last night you slept") : t("Good morning. Last night you were in bed for");
  const day = dayText(n.day);
  return asleep ? t("{day}, asleep for", { day }) : t("{day}, in bed for", { day });
}
