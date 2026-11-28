import { type ArchiveMaterialsFolded, archiveMaterialsUnit, extractTapeQuotes, type HeldRecord, type Paths, type Unit } from "@pol/app-kit";

export { extractTapeQuotes };

/** Pure order-invariant fold unit over visible City Archive items and the resident's own private Archive items for `@pol-market/post`. */
export function postMaterialsUnit(city: string): Unit<Paths<HeldRecord>, ArchiveMaterialsFolded> {
  return archiveMaterialsUnit(city, "post.materials");
}
