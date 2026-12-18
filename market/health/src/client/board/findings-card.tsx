import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronDown, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { findingsData } from "../chat/chat-findings.ts";
import type { Deps } from "../deps.ts";
import type { Finding, Findings } from "../lib/health/db/findings.ts";
import { digits, unitLabel } from "../model.ts";
import { metricTerm } from "../names.ts";
import { MetricName } from "../parts.tsx";

const t = domain("health");

const SHOWN = 3;

const CMP = { "<": "<", ">": ">", "<=": "≤", ">=": "≥" } as const;
const day = (x: { at: number; tz_min: number }): string => fmt.date(new Date(x.at), "short");
const amount = (x: { value: number; cmp?: Finding["cmp"] }, unit: string): string =>
  [`${x.cmp ? `${CMP[x.cmp]} ` : ""}${fmt.number(x.value, digits(x.value, true))}`, unitLabel(unit)].filter(Boolean).join(" ");

function placeOf(f: Finding): string {
  if (f.kind === "back") return t("Back in range");
  if (f.kind === "still") return f.side === "H" ? t("Still above range") : t("Still below range");
  return f.side === "H" ? t("Above range") : t("Below range");
}

function FindingsView({ list, onAsk, onSeen }: { list: readonly Finding[]; onAsk: () => void; onSeen: () => void }) {
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, SHOWN);
  return (
    <section className="h-cat h-find" aria-labelledby="h-find-t">
      <header className="h-cat-h">
        <h2 id="h-find-t">{t("New in your lab reports")}</h2>
      </header>
      <ul className="h-find-l">
        {shown.map((f) => (
          <li key={f.code}>
            <div className="h-find-r">
              <span className="h-find-n">
                <MetricName term={metricTerm(f.code, f.name)} />
              </span>
              <span className="h-tag" data-tone={f.kind === "back" ? undefined : "fair"}>
                {placeOf(f)}
              </span>
            </div>
            <p className="h-find-v">
              <b>{amount(f, f.unit)}</b>
              <span>{t("Reference: {range}", { range: f.ref })}</span>
              <span>{day(f)}</span>
            </p>
            {f.prev ? (
              <p className="h-find-p">{t("Before: {value} on {date}", { value: amount(f.prev, f.unit), date: day(f.prev) })}</p>
            ) : null}
          </li>
        ))}
      </ul>
      {list.length > shown.length ? (
        <button type="button" className="h-cat-more" onClick={() => setAll(true)}>
          {t("Show {n, number} More", { n: list.length - shown.length })} <ChevronDown aria-hidden="true" />
        </button>
      ) : null}
      <p className="h-find-w">
        {t(
          "Compared on this device with the ranges printed on your reports. Go over results outside their range with a doctor; if you feel seriously unwell, get medical help now.",
        )}
      </p>
      <div className="h-find-a">
        <Button variant="primary" onClick={onAsk}>
          <MessageCircle aria-hidden="true" /> {t("Ask the Health Assistant")}
        </Button>
        <Button variant="ghost" onClick={onSeen}>
          {t("Got it")}
        </Button>
      </div>
    </section>
  );
}

export function FindingsCard({
  deps,
  go,
  stamp,
  on,
}: {
  deps: Pick<Deps, "db" | "findingsSeen" | "draft" | "now">;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
}) {
  const [got, setGot] = useState<Findings | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void stamp;
    void deps.findingsSeen
      .read()
      .then((since) => deps.db.rpc.findings({ since, now: deps.now() }))
      .then(
        (f) => live && setGot(f),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [deps, stamp, on]);
  if (!got) return null;
  return (
    <FindingsView
      list={got.list}
      onAsk={() => {
        deps.draft.put({
          text: t("Explain these results and what I could do next."),
          data: {
            label: t("{n, plural, one {# lab result} other {# lab results}}", { n: got.list.length }),
            text: findingsData(got.list),
          },
        });
        go("health/chat/new");
      }}
      onSeen={() => {
        setGot(null);
        void deps.findingsSeen.mark(got.upTo).catch(() => undefined);
      }}
    />
  );
}
