import { useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import type { CvdRecord } from "../lib/health/db/cvd.ts";
import { type Assessment, assess } from "../lib/health/score/cvd/assess.ts";
import type { Facts } from "../lib/health/score/cvd/facts.ts";
import { type LabRow, labRows, type Nudge, nudges, type Tile } from "../lib/health/score/cvd/labs.ts";
import { RELEASE } from "../lib/health/score/cvd/registry.ts";
import { ageOf, type Profile } from "../profile.ts";
import { useToday } from "./sleep-today.ts";

const BP_QUIET = 90 * 86_400_000;

export interface CvdView {
  record: CvdRecord;
  profile: Profile;
  facts: Facts;
  result: Assessment;
  labs: { rows: LabRow[]; missing: Tile[] };
  nudges: Nudge[];
  reminders: Nudge[];
  now: number;
}

function factsOf(r: CvdRecord, p: Profile, now: number): Facts {
  return {
    sex: p.gender === "Male" ? "male" : p.gender === "Female" ? "female" : null,
    age: p.birth ? ageOf(p.birth, now) : null,
    region: r.region,
    north: r.north,
    urban: r.urban,
    chinese: r.chinese,
    answers: r.answers,
    bp: r.bp,
    waist: r.waist,
    labs: r.labs,
    lipids: r.lipids,
    restingHr: r.restingHr,
    hrv: r.hrv,
    vo2max: r.vo2max,
  };
}

export function viewOf(record: CvdRecord, profile: Profile, now: number): CvdView {
  const facts = factsOf(record, profile, now);
  const all = nudges(facts, now);
  const live = all.filter((n) => {
    const d = record.dismissed[n.why];
    return d === null || d + (n.why === "bp" ? BP_QUIET : 0) < n.at;
  });
  return {
    record,
    profile,
    facts,
    result: assess(facts, now, RELEASE),
    labs: labRows(facts, now),
    nudges: live.map((n) => n.why),
    reminders: all.map((n) => n.why),
    now,
  };
}

export function useCvd(
  deps: Pick<Deps, "db" | "profile">,
  stamp: number,
  on = true,
): { view: CvdView | null; failed: boolean; reload: () => void } {
  const now = useToday();
  const [view, setView] = useState<CvdView | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void stamp;
    void tick;
    void Promise.all([deps.db.rpc.cvdRecord({ now }), deps.profile.get().catch(() => ({}))]).then(
      ([r, p]) => {
        if (!live) return;
        setView(viewOf(r, p, now));
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, now, stamp, tick, on]);
  return { view, failed, reload: () => setTick((n) => n + 1) };
}
