import {
  applyPrefs,
  chain,
  clockOpts,
  dirOf,
  fmt,
  format,
  lang,
  resolve,
  sourceLang,
  type T,
  use,
  domain as v02Domain,
} from "./locale/i18n.ts";
import type { Pack } from "./locale/l10n/load.ts";

export type { T, Values } from "./locale/i18n.ts";
export { clockOpts, fmt, lang };

/** The words of a domain. */
export function domain(name: string): T {
  return v02Domain(name);
}

/** The words an app's pages are handed (`ctx.locale.bind`): its own domain's, then os's for what it does not say itself. */
export function appWords(name: string): T {
  const own = v02Domain(name);
  if (name === "os") return own;
  const common = v02Domain("os");
  const t = ((src: string, values?: Parameters<T>[1]): string => {
    const said = own(src, values);
    if (lang() === sourceLang(src)) return said;
    let plain: string;
    try {
      plain = format(src, values, sourceLang(src));
    } catch {
      plain = src;
    }
    return said !== plain ? said : common(src, values);
  }) as T;
  Object.defineProperty(t, "domain", { value: name });
  Object.defineProperty(t, "id", { value: own.id });
  return t;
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

export function applyPageWords(packs: Readonly<Record<string, Pack>>): void {
  const layers = chain().flatMap((locale) =>
    Object.entries(packs[locale] ?? {}).map(([domain, entries]) => ({ domain, locale, entries, tier: 4, safe: true, builtin: true })),
  );
  use(resolve(chain(), layers), { save: false });
}
