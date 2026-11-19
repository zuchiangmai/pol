/* 自己画整屏的应用（清单里 frame: "own"）用的几样小零件。布局各画各的，这里只放每个应用都要、又得长得一样的：
   - home()：回到桌面的键。带 data-home，桌面接住这一下；放在哪儿由应用定（侧栏顶上、顶栏左边、浮在封面上）。
   - back(href)：应用里一层层往回走的键（手机上从详情回列表）。
   - 窄和宽的分界：应用里用 @container app (min-width: 720px) 排两栏。窄的时候一次只看一层，宽的时候并排。 */
import { domain } from "./i18n.js";

const t = domain("os");

export const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 6l-6 6 6 6"/></svg>';

export const home = (cls = "") => `<button type="button" class="home${cls ? " " + cls : ""}" data-home aria-label="${t("返回桌面")}">${CHEVRON}</button>`;

export const back = (href, label = t("返回"), cls = "") => `<a class="home ghost${cls ? " " + cls : ""}" href="${href}" aria-label="${label}">${CHEVRON}</a>`;

/* 容器现在是窄还是宽：和样式表里 @container app (min-width: 720px) 同一条线。
   只在需要按宽窄决定「画哪一层」时用（比如窄的时候不画右栏），能用样式解决的就用样式 */
const WIDE = 720;
export const wide = (el) => (el.closest(".frame") || el).clientWidth >= WIDE;
