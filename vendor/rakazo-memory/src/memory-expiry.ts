import { wallClock } from "./wall-clock.ts";

const STAMP = /\(saved (\d{4}-\d{2}-\d{2})(?:, ends (.+))?\)$/;

export function latestEndedDate(now: Date): string {
  return wallClock(now, "Etc/GMT+12").slice(0, 10);
}

export function stampMemoryEntry(content: string, today: string, until = ""): string {
  const end = until
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^until\s+/i, "")
    .replace(/[()]/g, "");
  const text = withoutStamp((end ? content.replace(/\s+/g, " ") : content).trim());
  const ends = !end
    ? ""
    : isDate(end)
      ? `, ends ${end}`
      : `, ends when ${end.replace(/^when\s+/i, "")}`;
  return `${text} (saved ${today}${ends})`;
}

function withoutStamp(entry: string): string {
  const stamp = STAMP.exec(entry);
  return stamp ? entry.slice(0, stamp.index).trimEnd() : entry;
}

export function withoutSavedDate(entry: string): string {
  const stamp = STAMP.exec(entry);
  return stamp ? `${withoutStamp(entry)}${stamp[2] ? ` (ends ${stamp[2]})` : ""}` : entry;
}

function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

export function endDate(line: string): string | null {
  const end = STAMP.exec(line.trimEnd())?.[2];
  return end && isDate(end) ? end : null;
}

export function splitEndedEntries(
  content: string,
  today: string,
): { current: string; ended: string[] } {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const ended = lines.filter((line) => (endDate(line) ?? "9999-12-31") < today);
  if (!ended.length) return { current: content, ended };
  return { current: lines.filter((line) => !ended.includes(line)).join("\n"), ended };
}
