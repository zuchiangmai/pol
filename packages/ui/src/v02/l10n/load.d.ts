// What strict code needs of load.js.
/** Loads the built-in language packs the person's languages need and picks the words. */
export function bootL10n(): Promise<void>;
/** The languages that came with this build. */
export function builtinLocales(): string[];
