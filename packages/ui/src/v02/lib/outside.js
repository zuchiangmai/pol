/* App 内浏览器的那几张纸（存账号、扫码登录收身份、护照收邀请）共用的一段：链接摆在一格里，
   「用浏览器打开」在最前（outUrl 给得出地址时），跳不出去的——微信、QQ，或者点了 1.5 秒没动静——露出右上角菜单的那一句。
   复制链接各处自己接（各有各的复制和提示），这里只画 data-open 那个键 */
import { esc } from "./ui.js";
import { domain } from "./i18n.js";
import { outUrl, leave } from "./inapp.js";

const t = domain("os");

export function outsideHtml(url, { def = true } = {}) {
  const out = outUrl(url), d = def ? " data-default" : "";
  return `<input class="field mono" readonly value="${esc(url)}" aria-label="${t("链接")}" data-href>
    <div class="links">${out ? `<button type="button" class="btn primary big" data-out${d}>${t("用浏览器打开")}</button>` : ""}<button type="button" class="btn${out ? "" : " primary"} big" data-open${out ? "" : d}>${t("复制链接")}</button></div>
    <p class="meta" data-menu${out ? " hidden" : ""}>${t("请点右上角「…」选择「在浏览器打开」，或复制链接后在浏览器中打开")}</p>`;
}

export function wireOutside(box, url) {
  const b = box.querySelector("[data-out]"), menu = box.querySelector("[data-menu]");
  b?.addEventListener("click", async () => {
    b.disabled = true;
    const gone = await leave(outUrl(url));
    b.disabled = false;
    if (!gone && menu) menu.hidden = false;
  });
}
