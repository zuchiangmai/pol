/* 换语言：列出可选语言与跟随浏览器项，切换后立即生效。 */
import { applyPrefs, canon, chosen, domain, fmt, lang, PSEUDO, prefs, SOURCE } from "../i18n.ts";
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
  const cur = chosen() ? canon(first) || first : "";
  const set = new Set([SOURCE, ...builtinLocales(), ...known, ...(cur ? [cur] : [])]);
  set.delete(PSEUDO);
  const list: [string, string][] = [...set]
    .map((tag): [string, string] => [tag, fmt.language(tag, tag)])
    .sort((a, b) => a[1].localeCompare(b[1]));
  if (cur === PSEUDO) list.push([PSEUDO, `[Pseudo] ${PSEUDO}`]);
  const auto = `${t("跟随浏览器")} · ${fmt.language(canon(globalThis.navigator?.language || SOURCE) || SOURCE, lang() === PSEUDO ? "en" : lang())}`;
  return { cur, list, auto };
}

export function chooseLang(value: string): void {
  applyPrefs(value ? [value] : []).catch(() => location.reload());
}
