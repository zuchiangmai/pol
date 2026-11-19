/* 换语言：一个系统自己的下拉。头像菜单、邀请页、登录纸上都是它，市政厅「语言」也列这一份；点开就是各门语言用自己的话写的名字。
   列的是：跟着浏览器、仓库里带了的语言、社区有语言包的语言（语言服务经 knownLocales 告诉这里），再加上正在用的那门。 */
import { domain, prefs, chosen, applyPrefs, canon, fmt, lang, PSEUDO, SOURCE } from "../lib/i18n.js";
import { builtinLocales } from "./load.js";

const t = domain("os");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let known = [];
export const knownLocales = (list) => { known = list; };

/* 能选的：当前选的（空是跟着浏览器）、每门语言（标记和它自己的叫法）、「跟着浏览器」那一项的字 */
export function langChoices() {
  const cur = chosen() ? canon(prefs()[0]) || prefs()[0] : "";
  const set = new Set([SOURCE, ...builtinLocales(), ...known, ...(cur ? [cur] : [])]);
  set.delete(PSEUDO);
  const list = [...set].map((tag) => [tag, fmt.language(tag, tag)]).sort((a, b) => a[1].localeCompare(b[1]));
  if (cur === PSEUDO) list.push([PSEUDO, "[Pseudo] " + PSEUDO]);
  const auto = t("跟随浏览器") + " · " + fmt.language(canon(globalThis.navigator?.language || SOURCE) || SOURCE, lang() === PSEUDO ? "en" : lang());
  return { cur, list, auto };
}

/* 选一门：空是跟着浏览器。记在这台设备上。
   pol：不刷新页面，载好这门语言的包就照新的字重画（lib/i18n.js 的 applyPrefs）；载不上（断网）才刷新 */
export function chooseLang(value) { applyPrefs(value ? [value] : []).catch(() => location.reload()); }

/* 下拉的 HTML（给原生 DOM 的界面） */
export function langSelect(cls = "") {
  const { cur, list, auto } = langChoices();
  return `<select class="lang-pick${cls ? " " + cls : ""}" data-lang aria-label="${esc(t("语言"))}">
    <option value=""${cur ? "" : " selected"}>${esc(auto)}</option>
    ${list.map(([tag, name]) => `<option value="${esc(tag)}" lang="${esc(tag)}"${tag === cur ? " selected" : ""}>${esc(name)}</option>`).join("")}
  </select>`;
}

/* 接上 root 里所有的语言下拉 */
export function bindLang(root) {
  for (const el of root.querySelectorAll("select[data-lang]")) el.onchange = () => chooseLang(el.value);
}
