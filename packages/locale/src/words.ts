import { applyPrefs, clockOpts, dirOf, fmt, lang, type T, domain as v02Domain } from "./locale/i18n.ts";

export type { T, Values } from "./locale/i18n.ts";
export { clockOpts, fmt, lang };

/** The words of a domain. */
export function domain(name: string): T {
  return v02Domain(name);
}

/** The direction of the language in use. */
export const dir = (): "ltr" | "rtl" => dirOf(lang());

/**
 * Takes the person's language (an empty list: following the browser's) and applies it without a reload: the
 * packs it needs are loaded, `<html lang dir>` follows, and the locale row is told (locale/change).
 */
export const applyLanguages = (list: readonly string[]): Promise<void> => applyPrefs(list);

/**
 * An installed app's name in the person's language. The apps that came from
 * V0.2 have their names in V0.2's language packs, under the app's own domain
 * with the context "manifest.name"; a name nobody translated comes back as it
 * is, so this is safe for any app.
 */
export const appTitle = (app: string, title: string): string => domain(app)(title, { $ctx: "manifest.name" });
