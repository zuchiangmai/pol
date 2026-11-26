// The page's languages, as 设置's 语言 lists them (packages/app-hall
// client/): what can be picked and what is picked, the order words are looked
// for in, picking one (it applies at once, with no reload), how far each
// language that came with pol is translated, and the text still to translate.
// They are V0.2's (locale/i18n.js and locale/l10n/), one language state for the
// page, reached from an interface plugin's apply without the views' code.

import * as pick from "./locale/l10n/pick.ts";

export { chain, lang, PSEUDO, SOURCE } from "./locale/i18n.ts";
export type { Coverage, DomainCoverage } from "./locale/l10n/coverage.ts";
export { coverage, pct } from "./locale/l10n/coverage.ts";
export type { CatalogEntry } from "./locale/l10n/load.ts";
export { builtinPack, catalog } from "./locale/l10n/load.ts";

/**
 * What can be picked: the language in use (the one picked on this device, else English; empty while the browser's
 * are followed), each language by its tag and its name in itself, and what following the browser is called.
 */
export const choices: () => { cur: string; list: [string, string][]; auto: string } = pick.langChoices;

/** Picks a language (empty: following the browser's) and keeps the choice on this device; it applies at once, with no reload. */
export const choose: (tag: string) => void = pick.chooseLang;
