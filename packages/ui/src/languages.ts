// The page's languages, as 设置's 语言 lists them (packages/app-hall
// client/): what can be picked and what is picked, the order words are looked
// for in, picking one (it applies at once, with no reload), how far each
// language that came with pol is translated, and the text still to translate.
// They are V0.2's (locale/i18n.js and locale/l10n/), one language state for the
// page, reached from an interface plugin's apply without the views' code.

// @ts-expect-error V0.2's language menu is plain JavaScript with no types (apps/web's test imports it as such); what is used of it is typed below.
import * as pick from "./locale/l10n/pick.js";

export { chain, lang, PSEUDO, SOURCE } from "./locale/i18n.js";
export type { Coverage, DomainCoverage } from "./locale/l10n/coverage.js";
export { coverage, pct } from "./locale/l10n/coverage.js";
export type { CatalogEntry } from "./locale/l10n/load.js";
export { builtinPack, catalog } from "./locale/l10n/load.js";

/** What can be picked: the language picked on this device (empty: the browser's), each language by its tag and its name in itself, and what following the browser is called. */
export const choices: () => { cur: string; list: [string, string][]; auto: string } = pick.langChoices;

/** Picks a language (empty: the browser's) and keeps the choice on this device; it applies at once, with no reload. */
export const choose: (tag: string) => void = pick.chooseLang;
