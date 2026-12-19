import { domain, fmt } from "@pol/locale/words";
import type { SleepSource } from "../lib/health/db/sleep-night.ts";
import { SourceFold } from "../source-fold.tsx";
import { sourceName } from "../sources/sources.tsx";

const t = domain("health");

const sleepSourceName = (src: SleepSource): string =>
  src.connector === "room" ? `Eight Sleep · ${src.name || src.externalId}` : src.name || sourceName(src.connector);

function sourceLines(sources: readonly SleepSource[]): Array<{ name: string; last: string }> {
  const out = new Map<string, string>();
  for (const s of sources) {
    const name = sleepSourceName(s);
    const had = out.get(name);
    if (!had || s.last > had) out.set(name, s.last);
  }
  return [...out].map(([name, last]) => ({ name, last })).sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0));
}

export function SleepSources({ sources }: { sources: readonly SleepSource[] }) {
  const lines = sourceLines(sources);
  return lines.length ? (
    <SourceFold names={lines.map((l) => l.name)}>
      {lines.map((l) => (
        <div key={l.name} className="h-m">
          <span className="h-tag">{l.name}</span>
          {fmt.date(new Date(`${l.last}T12:00:00`), "short")}
        </div>
      ))}
    </SourceFold>
  ) : null;
}

export function bandLabel(band: 1 | 2 | 3 | 4): string {
  switch (band) {
    case 1:
      return t("Very regular");
    case 2:
      return t("Fairly regular");
    case 3:
      return t("Irregular");
    default:
      return t("Very irregular");
  }
}
