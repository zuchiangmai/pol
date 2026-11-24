/* 换语言：一个系统自己的下拉。头像菜单、邀请页、登录纸上都是它，市政厅「语言」也列这一份；点开就是各门语言用自己的话写的名字。 */
import { applyPrefs, canon, chosen, domain, fmt, lang, PSEUDO, prefs, SOURCE } from "../i18n.ts";
import { builtinLocales } from "./load.ts";

const t = domain("os");
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);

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

export function langSelect(cls = ""): string {
  const { cur, list, auto } = langChoices();
  return `<select class="lang-pick${cls ? ` ${cls}` : ""}" data-lang aria-label="${esc(t("语言"))}">
    <option value=""${cur ? "" : " selected"}>${esc(auto)}</option>
    ${list.map(([tag, name]) => `<option value="${esc(tag)}" lang="${esc(tag)}"${tag === cur ? " selected" : ""}>${esc(name)}</option>`).join("")}
  </select>`;
}

export function bindLang(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLSelectElement>("select[data-lang]")) el.onchange = () => chooseLang(el.value);
}
