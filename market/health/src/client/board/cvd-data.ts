import { useEffect, useMemo, useState } from "react";
import { useToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import type { Rider } from "../devices/bike/bike-vo2.tsx";
import type { CvdRecord } from "../lib/health/db/cvd.ts";
import { type Assessment, assess } from "../lib/health/score/cvd/assess.ts";
import type { Facts } from "../lib/health/score/cvd/facts.ts";
import { type LabRow, labRows, type Nudge, nudges, type Tile } from "../lib/health/score/cvd/labs.ts";
import { type FitRide, recentVo2, type Vo2Recent } from "../lib/health/score/fitness/vo2max.ts";
import { useOnce } from "../once.ts";
import { ageOf, type Profile } from "../profile.ts";
import { bandTone } from "./cvd-words.ts";

const PREVENT_RAISED = 7.5;
const BP_QUIET = 90 * 86_400_000;

export interface CvdView {
  record: CvdRecord;
  profile: Profile;
  facts: Facts;
  result: Assessment;
  labs: { rows: LabRow[]; missing: Tile[] };
  nudges: Nudge[];
  reminders: Nudge[];
  bikeVo2: Vo2Recent | null;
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

export function viewOf(record: CvdRecord, profile: Profile, now: number, rides: readonly FitRide[] = []): CvdView {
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
    result: assess(facts, now),
    labs: labRows(facts, now),
    nudges: live.map((n) => n.why),
    reminders: all.map((n) => n.why),
    now,
    bikeVo2: recentVo2(rides, (at) => (profile.birth ? ageOf(profile.birth, at) : null), now),
  };
}

const raised = (r: Assessment): boolean =>
  r.kind === "group" || (r.kind === "risk" && (r.band === null ? r.pct >= PREVENT_RAISED : bandTone(r.model, r.band) !== "ok"));

export function riderOf(view: CvdView): Rider {
  const a = view.facts.answers;
  return {
    birth: view.profile.birth,
    bpMed: a.bpMed === "yes",
    pregnant: a.pregnant === "yes",
    careful: raised(view.result) || a.known === "yes" || a.pregnant === "yes",
  };
}

export function useCvd(
  deps: Pick<Deps, "db" | "profile">,
  stamp: number,
  on = true,
  fitness = true,
): { view: CvdView | null; failed: boolean; reload: () => void } {
  const now = useToday();
  const [base, setBase] = useState<{ record: CvdRecord; profile: Profile; now: number } | null>(null);
  const [rides, setRides] = useState<FitRide[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const once = useOnce(deps.db);
  useEffect(() => {
    if (!on) return;
    const read = once(`${stamp} ${tick} ${now} ${fitness}`);
    if (!read) return;
    let live = true;
    const rides = fitness ? deps.db.rpc.fitRides({ now }) : null;
    void Promise.all([deps.db.rpc.cvdRecord({ now }), deps.profile.get(), rides?.catch(() => null)]).then(
      ([r, p, k]) => {
        if (!live) return;
        if (k !== null) read();
        setBase({ record: r, profile: p, now });
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    void rides?.then(
      (r) => live && setRides(r),
      () => live && setRides((had) => had ?? []),
    );
    return () => {
      live = false;
    };
  }, [deps, now, stamp, tick, on, fitness, once]);
  const view = useMemo(
    () => (base && (rides || !fitness) ? viewOf(base.record, base.profile, base.now, rides ?? []) : null),
    [base, rides, fitness],
  );
  return { view, failed, reload: () => setTick((n) => n + 1) };
}
