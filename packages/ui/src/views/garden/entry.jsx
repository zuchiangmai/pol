/* 园地的入口，照 V0.2 index.js 末尾的 Entry：打开园地是块式编辑器；还不是这座城的居民，先给一张纸去护照入住。
   发布的纸开着时，身份往 garden.handle 那一格放短名那一行（经 portal 画进纸里）；第一次进来走一遍引导。
   api 是应用交来的（market/garden），flows.js 在它上面加页面这一侧的事，合起来就是 V0.2 的视图拿到的那一份。 */
import { Fragment, createElement, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { esc } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";
import { GardenGuide } from "./components/GardenGuide.tsx";
import { flows, outlet } from "./flows.js";
import { GardenView } from "./view.jsx";
import "./read/read.css";
import "./read/themes.css";
import "./garden.css";

const t = domain("garden");

/* 发布的纸开着时，身份放进 garden.handle 的那一行经 portal 画进纸里；纸收起就撤 */
function HandleOutlet({ outlet: o, renderSlot }) {
  const at = useSyncExternalStore(o.watch, o.get);
  return at && renderSlot ? createPortal(renderSlot("garden.handle", at.owner), at.el) : null;
}

/* 服务器归哪座城还不知道：没有城可申请，不给去护照的按钮 */
const gateHtml = (os) => {
  const c = os.city.host();
  return c
    ? `<p class="big">${esc(t("先成为{city}的居民，才能创建园地", { city: c.name, $note: "city 是此服务器所属城的名字。还不是居民时，打开园地给出这一页和一张纸，去护照入住" }))}</p><p><button class="btn primary" data-go>${esc(t("前往护照"))}</button></p>`
    : `<p class="big">${esc(t("此服务器尚未指定所属的城，暂时无法创建园地", { $note: "服务器的运营者没写 home.txt：没有城可以申请入住" }))}</p><p>${esc(t("请联系服务器的运营者"))}</p>`;
};

/* 只有一张纸：一句话、一个按钮。自己关掉纸就回桌面；城的数据到了、判成居民时收起纸留在园地 */
function ResidentGate({ os, api }) {
  const gate = useRef(null);
  useEffect(() => {
    let stay = false, paint = null;
    const close = os.sheet(`<div data-gate>${gateHtml(os)}</div>`, (el, shut) => {
      paint = () => {
        el.querySelector("[data-gate]").innerHTML = gateHtml(os);
        const go = el.querySelector("[data-go]");
        if (go) go.onclick = () => { stay = true; shut(); os.go(`passport/apply/${os.city.host().id}?next=garden`); };
      };
      paint();
      return () => { paint = null; if (!stay) os.go(""); };
    });
    gate.current = () => { stay = true; close(); };
    const off = os.city.on(() => { if (api.hosted()) gate.current?.(); else paint?.(); });
    return () => { off(); stay = true; close(); };
  }, []);
  return createElement("div", { className: "page" });
}

export function GardenEntry({ os, api, sub, renderSlot }) {
  const handleOutlet = useMemo(() => outlet(), []);
  const full = useMemo(() => flows(os, api, handleOutlet), [os, api, handleOutlet]);
  const home = useSyncExternalStore((fn) => { const a = os.city.on(fn), b = api.subscribe(fn); return () => { a(); b(); }; }, api.hosted);
  const head = String(sub || "").split("/")[0];
  const visitor = head.startsWith("@");
  if (!visitor && !home) return createElement(ResidentGate, { os, api });
  /* 居民进块式编辑器 */
  return createElement(Fragment, null,
    createElement(GardenView, { os, sub, api: full }),
    createElement(HandleOutlet, { outlet: handleOutlet, renderSlot }),
    visitor ? null : createElement(GardenGuide, { guide: api.guide }));
}
