import { type ArchiveMaterialsFolded, archiveMaterialsUnit, extractTapeQuotes, type HeldRecord, type Paths, type Unit } from "@pol/app-kit";

export { extractTapeQuotes };

export function postMaterialsUnit(city: string, includeEvents = true): Unit<Paths<HeldRecord>, ArchiveMaterialsFolded> {
  return archiveMaterialsUnit(city, "post.materials", includeEvents);
}
