import {
  type CityView,
  calendarFromHeld,
  capabilitiesFromHeld,
  EMPTY_PATHS,
  type EventCapabilityMap,
  entriesOf,
  type FileMaterial,
  FileMaterials,
  type Happening,
  type HeldRecord,
  Hidden,
  type Item,
  LiveHides,
  type LiveReport,
  LiveReports,
  latest,
  Marks,
  type Material,
  Materials,
  type Paths,
  parseHeld,
  retractPath,
  type Take,
  Takes,
  type Unit,
  type V02Archive,
  v02FromHeld,
} from "@pol/app-kit";
import type { ArcMarkTo } from "./model.ts";
import { Channels, Comments, Connects, type Edit, Edits, Sharers } from "./records.ts";

export interface ArchiveSlice {
  readonly channels: readonly Item<{
    readonly title: string;
    readonly about?: string | undefined;
    readonly status?: "open" | "closed" | undefined;
    readonly set?: boolean | undefined;
  }>[];
  readonly items: readonly Item<Material>[];
  readonly files: readonly Item<FileMaterial>[];
  readonly connects: readonly Item<{ readonly chan: string; readonly to: string; readonly off?: boolean | undefined }>[];
  readonly edits: readonly Item<Edit>[];
  readonly sharers: readonly Item<{
    readonly sharer: { readonly by?: string | undefined; readonly who?: string | undefined; readonly url?: string | undefined };
  }>[];
  readonly marks: readonly Item<{ readonly to: ArcMarkTo }>[];
  readonly hides: readonly Item<object>[];
  readonly comments: readonly Item<{ readonly item: string; readonly text: string }>[];
  readonly takes: readonly Take[];
  readonly reports: readonly LiveReport[];
  readonly liveHides: readonly Item<object>[];
  readonly v02: V02Archive;
  readonly calendar: (city: CityView) => readonly Happening[];
  /** Each event's capabilities, folded as 活动 folds them (capabilitiesFromHeld), by its ref. */
  readonly capabilities: (city: CityView) => ReadonlyMap<string, EventCapabilityMap>;
}

function isRelevant(type: string): boolean {
  return (
    type.startsWith("arc/") ||
    type.startsWith("ev/") ||
    type.startsWith("tape/") ||
    type === "live/report" ||
    type === "live/hide" ||
    type === "sola/auto" ||
    type === "v02/link"
  );
}

/** Pure order-invariant fold unit for archive's city records. */
export function archiveUnit(city: string): Unit<Paths<HeldRecord>, ArchiveSlice> {
  return {
    key: "archive.records",
    reads: [
      { to: city, type: "arc/*" },
      { to: city, type: "ev/*" },
      { to: city, type: "tape/*" },
      { to: city, type: "live/report" },
      { to: city, type: "live/hide" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "arc/*" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "tape/*" },
    ],
    settleMs: 32,
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): ArchiveSlice {
      const all = entriesOf(state)
        .slice()
        .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.rawCid.compare(b.rawCid)))
        .map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      return {
        channels: parseHeld(all, Channels, city),
        items: v02.with(Materials, parseHeld(all, Materials, city)),
        files: v02.with(FileMaterials, parseHeld(all, FileMaterials, city)),
        connects: parseHeld(all, Connects, city),
        edits: parseHeld(all, Edits, city),
        sharers: parseHeld(all, Sharers, city),
        marks: parseHeld(all, Marks, city),
        hides: parseHeld(all, Hidden, city),
        comments: v02.with(Comments, parseHeld(all, Comments, city)),
        takes: v02.with(Takes, parseHeld(all, Takes, city)),
        reports: parseHeld(all, LiveReports, city),
        liveHides: parseHeld(all, LiveHides, city),
        v02,
        calendar: (view) => calendarFromHeld(all, view, v02),
        capabilities: (view) => capabilitiesFromHeld(all, view, v02),
      };
    },
  };
}
