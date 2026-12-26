import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { useEffect, useState } from "react";
import type { MetricHit } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import { unitLabel } from "./model.ts";
import { codesNamed, lineCode, metricName } from "./names.ts";
import { useLive } from "./parts.tsx";

const t = domain("health");

export function MetricPicker({ db, onPick, label }: { db: Deps["db"]; onPick: (m: MetricHit) => void; label: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MetricHit[] | null>(null);
  const [failed, setFailed] = useState(false);
  const ready = useLive().useDb((x) => x.state === "ready");
  useEffect(() => {
    setFailed(false);
    if (!q.trim() || !ready) return setHits(null);
    let live = true;
    const named = codesNamed(q);
    Promise.all([db.rpc.searchMetrics({ q }), named.length ? db.rpc.metricsByCode({ codes: named }) : Promise.resolve([])])
      .then(([found, local]) => {
        if (!live) return;
        const seen = new Set(local.map((m) => m.code));
        setFailed(false);
        setHits([...local, ...found.filter((m) => !seen.has(m.code))]);
      })
      .catch(() => {
        if (!live) return;
        setHits(null);
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [q, db, ready]);
  return (
    <div className="h-pick">
      <div className="h-find">
        <Input
          label={label}
          placeholder={t("Search by metric name or code")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
      </div>
      {failed ? (
        <p className="h-warn" role="alert">
          {t("Can’t read the data.")}
        </p>
      ) : null}
      {hits && !hits.length ? <p className="h-note">{t("No metrics found")}</p> : null}
      {hits?.length ? (
        <ul className="h-hits">
          {hits.map((m) => (
            <li key={m.code}>
              <Button variant="ghost" className="h-hit" onClick={() => onPick(m)}>
                <span className="h-hit-n">{metricName(m.code, m.name)}</span>
                <span className="h-hit-c">{[lineCode(m.code), m.unit ? unitLabel(m.unit) : null].filter(Boolean).join(" · ")}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function UnitChoice({
  units,
  value,
  onChange,
  label,
}: {
  units: string[];
  value: string | null;
  onChange: (u: string) => void;
  label: string;
}) {
  return (
    <fieldset className="h-seg">
      <legend>{label}</legend>
      {units.map((u) => (
        <Button key={u} variant={value === u ? "primary" : "secondary"} aria-pressed={value === u} onClick={() => onChange(u)}>
          {unitLabel(u) || u || t("No unit")}
        </Button>
      ))}
    </fieldset>
  );
}
