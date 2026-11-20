// What strict code needs of load.js.
/** Loads the built-in language packs the person's languages need and picks the words. */
export function bootL10n(): Promise<void>;
/** The languages that came with this build. */
export function builtinLocales(): string[];
/** One source sentence as the catalogue keeps it, with what translators are told of it. */
export interface CatalogEntry {
  readonly s: string;
  readonly ctx?: string;
  readonly note?: string;
  readonly max?: number;
  readonly key?: boolean;
  readonly prev?: readonly string[];
}
/** Every source sentence, by domain and id; loaded only when asked for. */
export function catalog(): Promise<Record<string, Record<string, CatalogEntry>>>;
/** A built-in language's pack, by domain and id; null for a language that did not come with this build. */
export function builtinPack(loc: string): Promise<Record<string, Record<string, string>> | null>;
