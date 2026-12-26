import type { BodyScan, LatestRow } from "./db/handlers.ts";
import { cardRow } from "./devices/bike/bike-model.ts";
import type { DynamoTest } from "./devices/dynamo/dynamo-model.ts";
import { type FdSession, withBestJump } from "./devices/forcedecks/fd-model.ts";
import { withoutScans } from "./devices/seca/seca-model.ts";
import { type Group, groupLatest } from "./model.ts";
import { ROOM_CODES } from "./room/room-chart.tsx";

export interface Kept {
  rows: LatestRow[] | null;
  scans?: BodyScan[] | null;
  fd?: FdSession[] | null;
  dynamo?: DynamoTest[] | null;
}

export function latestGroups({ rows, scans, fd, dynamo }: Kept): Group[] {
  if (!rows) return [];
  const groups = groupLatest(
    withBestJump(withoutScans(rows, scans ?? []), fd?.[0]).filter(
      (r) => cardRow(r.code) && !ROOM_CODES.has(r.code) && !r.code.startsWith("x:dynamo/") && !r.code.startsWith("x:cvd_"),
    ),
    dynamo?.some((x) => x.mode !== null) ? ["force"] : [],
  );
  return scans?.length && !groups.some((g) => g.category === "body") ? [{ category: "body", rows: [] }, ...groups] : groups;
}
