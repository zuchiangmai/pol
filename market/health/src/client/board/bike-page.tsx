import { useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import type { BikeRide, BikeSeries } from "../devices/bike/bike-model.ts";
import { BikeReport } from "../devices/bike/bike-report.tsx";
import { riderOf, useCvd } from "./cvd-data.ts";

const RIDER_MS = 2_000;

export function BikePage({
  deps,
  rides,
  series,
  stamp,
  on,
  go,
  back,
}: {
  deps: Pick<Deps, "db" | "profile">;
  rides: BikeRide[] | null;
  series: (r: BikeRide) => Promise<BikeSeries | null>;
  stamp: number;
  on: boolean;
  go: (path: string) => void;
  back: () => void;
}) {
  const { view, failed } = useCvd(deps, stamp, on, false);
  const [waited, setWaited] = useState(false);
  const missing = !!rides?.length && !view && !failed;
  useEffect(() => {
    if (!missing) return;
    const timer = setTimeout(() => setWaited(true), RIDER_MS);
    return () => clearTimeout(timer);
  }, [missing]);
  return <BikeReport rides={missing && !waited ? null : rides} series={series} rider={view ? riderOf(view) : null} go={go} back={back} />;
}
