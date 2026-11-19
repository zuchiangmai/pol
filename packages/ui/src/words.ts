// The person's words for the shell and the plugins that came with pol: the
// same language state as the views (V0.2's i18n.js, one instance for the
// page), reached without loading the React layer.
//
//   const t = domain("os");      // a domain of V0.2's catalogue, or "pol-<page>" for pol's own sentences
//   t("护照");                     // called while drawing, never at a module's top level
//   t("{n} 项待处理", { n: 3 });
//
// A sentence V0.2 had is written as V0.2 wrote it, in V0.2's domain, so its
// translations apply; pol's own sentences live in domains named "pol-…"
// (apps/web/test/words-catalog.test.ts holds both to that). The words arrive after the
// page starts (the React layer loads the packs) and change when the person
// picks another language: `onWords` says when, so the page is drawn again.

import { applyPrefs, clockOpts, dictOf, dirOf, fmt, lang, type T, domain as v02Domain } from "./v02/lib/i18n.js";

export type { T, Values } from "./v02/lib/i18n.js";
export { clockOpts, fmt, lang };

/** The event V0.2's i18n.js sends when the words in use change (packs arrived, or another language). */
const EVENT = "sibian:l10n";

/** The domains asked for through this module: what a change of words is looked for in. */
const asked = new Set<string>();

/** The words of a domain. */
export function domain(name: string): T {
  asked.add(name);
  return v02Domain(name);
}

/** What the words of the asked domains are now: a change in it is a change a person would see. */
function fingerprint(): string {
  const parts = [lang()];
  for (const name of [...asked].sort()) parts.push(name, JSON.stringify(dictOf(name)));
  return parts.join("\u0000");
}

/**
 * Calls `listener` when the words of a domain asked for here changed, or the language did; what it
 * returns stops that. Words picked again to the same result (the packs arriving for the words this
 * device kept) call nothing, so a page is not drawn again under a person's hands for no change.
 */
export function onWords(listener: () => void): () => void {
  let last = fingerprint();
  const changed = (): void => {
    const now = fingerprint();
    if (now === last) return;
    last = now;
    listener();
  };
  globalThis.addEventListener?.(EVENT, changed);
  return () => globalThis.removeEventListener?.(EVENT, changed);
}

/** The direction of the language in use. */
export const dir = (): "ltr" | "rtl" => dirOf(lang());

/**
 * Takes the person's language (an empty list: the browser's) and applies it without a reload: the
 * packs it needs are loaded, `<html lang dir>` follows, and `onWords` listeners are called.
 */
export const applyLanguages = (list: readonly string[]): Promise<void> => applyPrefs(list);

/**
 * An installed app's name in the person's language. The apps that came from
 * V0.2 have their names in V0.2's language packs, under the app's own domain
 * with the context "manifest.name"; a name nobody translated comes back as it
 * is, so this is safe for any app.
 */
export const appTitle = (app: string, title: string): string => domain(app)(title, { $ctx: "manifest.name" });
