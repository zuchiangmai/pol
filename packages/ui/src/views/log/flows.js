/* 日志 on the page's side: what V0.2's src/apps/log/index.js did with the page, kept as it was — the sheet of
   导出、导入、当面递, the paste sheet, the download, and the line said after checking again or reading a file.
   The records are the plugin's (packages/app-log): it hands over a LogApi (@pol/app-kit/views/log); here
   the view (view.jsx) is given that api with V0.2's two actions, `check` and `more`, added.

   What is pol's, not V0.2's:
   - The file is pol's (packages/app-log README.md "文件"): signed bytes and bodies, not V0.2's facts.
   - After checking again, the records that did not pass are listed on a sheet with why; the ones whose
     signer's keys could not be read now (no network) are counted apart, not as failures.
   - After reading a file, the records that were not kept are listed on a sheet with why.
   - 当面发送 / 当面接收 wait for a transport between devices: the plugin says so, and the line is said. */
import { createElement, useMemo } from "react";
import { download, esc } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";
import { LogView } from "./view.jsx";

const t = domain("log");

/* V0.2's describe(r): 已接收 · 已存在 · 拒收 */
const describe = (r) => [t("已接收 {n} 条", { n: r.kept }), r.held && t("已存在 {n}", { n: r.held }), r.refused.length && t("拒收 {n}", { n: r.refused.length })].filter(Boolean).join(" · ");

/* The ones that were not kept or did not pass, on a sheet: which one and why */
function listSheet(os, title, rows) {
  os.sheet(`<h2>${esc(title)}</h2><ul class="plain set lg-menu">${rows.map((r) => `<li><span class="lg-id">${esc(r.id ? r.id.slice(-8) : "#" + (r.index + 1))}</span> ${esc(r.type ? r.type + " · " : "")}${esc(r.why)}</li>`).join("")}</ul>
    <div class="links" style="margin-top:12px"><button class="link" data-close>${t("关闭")}</button></div>`);
}

export function logActions(os, log) {
  const take = async (text) => {
    const r = await log.importText(text);
    os.toast(describe(r), r.refused.length > 0);
    if (r.refused.length) listSheet(os, t("拒收 {n}", { n: r.refused.length }), r.refused);
    return r;
  };
  const check = async () => {
    try {
      const r = await log.check();
      const unchecked = r.unchecked ? " · " + t("{n} 条现在读不到钥匙，没有验完", { n: r.unchecked }) : "";
      os.toast((r.failed.length ? t("{n} 条未通过验证", { n: r.failed.length }) : t("{n} 条全部通过验证", { n: r.passed })) + unchecked, r.failed.length > 0 || r.unchecked > 0);
      if (r.failed.length) listSheet(os, t("{n} 条未通过验证", { n: r.failed.length }), r.failed);
    } catch (e) { os.toast(e.message, true); }
  };
  const pasteSheet = () => os.sheet(`<h2>${t("粘贴导入")}</h2><textarea class="field" id="lgIn" rows="8" spellcheck="false" aria-label="${t("记录", { $ctx: "输入框：粘贴进来的记录" })}"></textarea>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("导入")}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box, close) => {
      box.querySelector("[data-yes]").onclick = async () => {
        try { const text = box.querySelector("#lgIn").value; close(); await take(text); }
        catch (e) { box.querySelector("[data-err]").textContent = e.message; }
      };
    });
  /* 不常用的几样收进一张纸：导出、导入、当面递 */
  const more = () => os.sheet(`<h2>${t("记录", { $ctx: "标题：导出、导入记录的菜单" })}</h2><ul class="plain set lg-menu">
      <li><button class="link" data-m="mine">${t("导出本人签名的记录")}</button></li><li><button class="link" data-m="all">${t("导出全部")}</button></li>
      <li><label class="link">${t("导入文件")}<input type="file" accept=".json,application/json" hidden data-file></label></li><li><button class="link" data-m="paste">${t("粘贴导入")}</button></li>
      <li><button class="link" data-m="give">${t("当面发送")}</button></li><li><button class="link" data-m="take">${t("当面接收")}</button></li></ul>`,
    (box, close) => {
      box.onclick = async (ev) => {
        const m = ev.target.closest("[data-m]")?.dataset.m;
        if (!m) return;
        close();
        try {
          if (m === "mine") download(os, t("本人签名的记录", { $note: "导出的文件名，后面会接 .json" }) + ".json", await log.exportText("mine"));
          if (m === "all") download(os, t("全部记录", { $note: "导出的文件名，后面会接 .json" }) + ".json", await log.exportText("all"));
          if (m === "paste") pasteSheet();
          if (m === "give") await log.give();
          if (m === "take") await log.take();
        } catch (e) { os.toast(e.message, true); }
      };
      box.querySelector("[data-file]").onchange = async (ev) => { close(); try { await take(await ev.target.files[0].text()); } catch (e) { os.toast(e.message, true); } };
    });
  return { check, more, take };
}

/* The page: V0.2's view, given the plugin's api with V0.2's two actions */
export function LogPage(props) {
  const { os, api: log } = props;
  const api = useMemo(() => ({ ...log, ...logActions(os, log), kept: log.kept }), [os, log]);
  return createElement(LogView, { ...props, api });
}
