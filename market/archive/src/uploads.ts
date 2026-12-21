import {
  DeckArticles,
  DeckMaterials,
  draftMap,
  FileMaterials,
  type Item,
  LiveReports,
  Materials,
  PostNotes,
  type RecordPath,
  Reels,
  Takes,
  type Unit,
} from "@pol/app-kit";

const sources = [Materials, FileMaterials, DeckMaterials, DeckArticles, Takes, Reels, LiveReports, PostNotes];
const pathOf = ({ by, type, key }: RecordPath) => `${by}\u0000${type}\u0000${key}`;
export type UploadTimes = ReadonlyMap<string, number>;

export function firstUploads(city: string): Unit<UploadTimes> {
  return {
    key: "archive.first-uploads",
    version: 1,
    localOnly: true,
    reads: sources.map(({ type }) => ({ to: city, type, all: true })),
    init: () => new Map(),
    apply(state, { header, body }, draft) {
      if (header.to !== city || !body) return state;
      const path = pathOf(header);
      const at = Number(header.at);
      if (at >= (state.get(path) ?? Infinity) || !sources.find((source) => source.type === header.type)?.fits(body)) return state;
      return draftMap(state, draft).set(path, at);
    },
    retract(state, path, draft) {
      const key = pathOf(path);
      if (!state.has(key)) return state;
      const next = draftMap(state, draft);
      next.delete(key);
      return next;
    },
    view: (state) => state,
  };
}

export function uploadedAt(times: UploadTimes | undefined, type: string, item: Item<unknown>): number {
  if (item.archived || !times) return item.at;
  return Math.min(item.at, times.get(pathOf({ by: item.by, type, key: item.key })) ?? item.at);
}
