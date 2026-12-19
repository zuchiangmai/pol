import type { Deps } from "../deps.ts";
import type { BikeRide, BikeSeries } from "../devices/bike/bike-model.ts";
import { BikeReport } from "../devices/bike/bike-report.tsx";
import { riderOf, useCvd } from "./cvd-data.ts";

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
  const { view } = useCvd(deps, stamp, on, false);
  return <BikeReport rides={rides} series={series} rider={view ? riderOf(view) : null} go={go} back={back} />;
}
