/* 换语言：列出可选语言与跟随浏览器项，切换后立即生效。 */
import { applyPrefs, canon, DEFAULT_LANG, domain, fmt, followsBrowser, lang, PSEUDO, prefs, SOURCE } from "../i18n.ts";
import { builtinLocales } from "./load.ts";

const t = domain("os");

let known: readonly string[] = [];
export const knownLocales = (list: readonly string[]): void => {
  known = list;
};

export interface LangChoices {
  readonly cur: string;
  readonly list: [string, string][];
  readonly auto: string;
}

export function langChoices(): LangChoices {
  const first = prefs()[0] ?? "";
  // The language picked on this device; empty while the browser's are followed (never picked, or picked so).
  const cur = followsBrowser() ? "" : canon(first) || first;
  const set = new Set([SOURCE, ...builtinLocales(), ...known, ...(cur ? [cur] : [])]);
  set.delete(PSEUDO);
  const list: [string, string][] = [...set]
    .map((tag): [string, string] => [tag, fmt.language(tag, tag)])
    .sort((a, b) => a[1].localeCompare(b[1]));
  if (cur === PSEUDO) list.push([PSEUDO, `[Pseudo] ${PSEUDO}`]);
  const browser = canon(globalThis.navigator?.language || DEFAULT_LANG) || DEFAULT_LANG;
  const auto = `${t("跟随浏览器")} · ${fmt.language(browser, lang() === PSEUDO ? "en" : lang())}`;
  return { cur, list, auto };
}

/** Picks a language; an empty value picks following the browser's. */
export function chooseLang(value: string): void {
  applyPrefs(value ? [value] : []).catch(() => location.reload());
}
