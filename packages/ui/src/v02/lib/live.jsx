/* 应用用 React 画界面时用的几样东西。应用经 os.view(组件, { react: true }) 把组件直接放进 main 插槽（键是应用名），
   组件拿到 { os, sub, renderSlot }：sub 是地址里应用名后面那一截；renderSlot(名字) 画出别的应用放进这一页的东西（子插槽）。
   记录变了只重画变了的那几块，输入框里写了一半的字、光标、滚动位置都还在。

   - useFacts(os, 选择器, { reads, every, also, deps })：从事实算出来的一个值，代替 useTick + useMemo。reads 这几类记录变了才重算
     （按类型的版本号核对，一批一次），城的数据变了、换了城、认识的人变了、also 里的订阅响了、every 到点了、deps 变了也重算；
     别的记录进来不重算、不重画。建在 useSyncExternalStore 上，同一次渲染里读到的是同一份。核心在 lib/select.js。
     const w = useFacts(os, () => api.world(), { reads: ["ev/*", "id/*"], also: [api.onChange] })。
   - useTick(os, 类型们, { every, also })：这几类记录进来了（一批一次）、换了城、城的记录变了（经大使馆的窗口 os.city.on）、认识的人变了（os.circle.on），就变一下的数。16ms 内来的合成一次。
     every 是每隔多久也变一下（跟着时间走的界面）；also 是另外几个订阅函数（sub(fn) 返回取消订阅），比如中继连上、断开。
     拿它当 useMemo 的依赖：const w = useMemo(world, [tick])。新写的用 useFacts。
   - Editable：行内编辑，和 ui.js 的 bindEdits 同一套（点了就改，停手或离开就存）。
   - Raw：放一段现成的 SVG（印纹、插画）。
   - later(应用名, 取界面, 样式们)：界面按需载入（见下）。 */
import { createElement, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CHEVRON } from "./frame.js";
import { Inline } from "./placed.ts";
import { bindEdit } from "./ui.js";
import { selection } from "./select.js";
import { domain } from "./i18n.js";
import { reload, reportFailed } from "./reload.js";

const t = domain("os");

/* 应用的界面按需载入。应用挂上时只登记、只做后台的事（订中继、算角标、往别人留的位置里放东西），
   界面的代码第一次画的时候才取：开机不用把每个应用的界面都下下来、跑一遍。
   load 返回组件（() => import("./view.jsx").then((m) => m.XView)）；styles 是这个应用的样式表（ui.js 的 stylesheet 给的 Promise），
   代码和样式都到了才画，免得先闪一下没样式的页面。
   没到之前：头四百毫秒是空的（多数时候代码就在这台设备上，一闪就到）；再久就画一页「正在打开…」。
   这一页带返回键：应用自己画整屏时返回键在它的界面里，界面没到就没有，网慢的时候人就困在一页空白上。
   只有应用自己的整页画它。放在别人页面里的一格（os.fill，内核包的时候记着，lib/placed.ts）没到就是空的；
   应用自己页面里另外的一小块（和整页并排画的引导、浮层）写 page: false，也是空的。
   直接打开这个应用的地址（/<应用名>/…）时，挂上就开始取，不等桌面把它画出来。
   取不到就给一个再试的按钮：浏览器记着载不上的模块，这一页里再取还是失败，所以再试是整页重新载入（lib/reload.js，先换上新版）。 */
const SLOW = 400;
export function later(id, load, styles = [], { page = true } = {}) {
  let got = null, pending = null;
  const fetch = () => (pending ||= Promise.all([load(), ...styles]).then(([C]) => (got = C), (e) => { pending = null; throw e; }));
  if (globalThis.location?.pathname.split("/")[1] === id) fetch().catch(() => {});
  function Later(props) {
    const [, redraw] = useState(0), [failed, setFailed] = useState(false), [slow, setSlow] = useState(false);
    const inline = useContext(Inline);
    const pull = () => fetch().then(() => redraw((n) => n + 1), (e) => { reportFailed(e); setFailed(true); });
    useEffect(() => {
      if (got) return undefined;
      pull();
      const timer = setTimeout(() => setSlow(true), SLOW);
      return () => clearTimeout(timer);
    }, []);
    if (got) return createElement(got, props);
    const again = failed ? createElement("p", { className: "empty" }, createElement("button", { className: "link", onClick: () => reload() }, t("加载失败，点击重试"))) : null;
    if (!page || inline) return again;
    if (!failed && !slow) return null;
    /* 返回键带 data-home：桌面接住这一下（system/desktop.tsx 的 homeClick）。桌面给了顶栏的应用（没写 frame: "own"）顶栏上已经有 */
    const own = props.os?.manifest?.frame === "own";
    return createElement("div", { className: "page" },
      own ? createElement("div", { className: "wait-bar" }, createElement("button", { type: "button", className: "home", "data-home": true, "aria-label": t("返回桌面"), dangerouslySetInnerHTML: { __html: CHEVRON } })) : null,
      again || createElement("p", { className: "empty" }, t("正在打开…")));
  }
  Later.preload = fetch;
  return Later;
}

export function useTick(os, patterns, { every = 0, also = [] } = {}) {
  const [tick, setTick] = useState(0);
  const key = patterns.join(" ");
  useEffect(() => {
    let t = 0;
    const bump = () => { if (!t) t = setTimeout(() => { t = 0; setTick((n) => n + 1); }, 16); };
    const offs = [os.onBatch(patterns, bump), os.city.on(bump), ...(os.circle ? [os.circle.on(bump)] : []), ...also.map((sub) => sub(bump))];
    const timer = every ? setInterval(bump, every) : 0;
    return () => { clearTimeout(t); clearInterval(timer); offs.forEach((off) => off()); };
  }, [os, key, every]);
  return tick;
}

/* 从事实算出来的一个值（见文件开头）。reads 默认是清单的 reads；also、every 和 reads 一样只在挂上时取一次（换了 reads、every 才重订） */
export function useFacts(os, select, { reads = os.manifest.reads || [], also = [], every = 0, deps = [] } = {}) {
  const key = reads.join(" ");
  const sel = useMemo(() => selection(os, { reads, also, every }), [os, key, every]);
  return useSyncExternalStore(sel.subscribe, () => sel.snapshot(select, deps)).value;
}

/* 行内编辑的一个字段。value 从外面变了（别处改的），不在改的时候就换上；onSave(新值, 这个元素) 返回 false 或一句话表示没存上 */
export function Editable({ as = "span", value = "", onSave, ph = "", max = 0, multi = false, className, ...rest }) {
  const ref = useRef(null), save = useRef(onSave);
  save.current = onSave;
  useLayoutEffect(() => {
    const n = ref.current;
    n.textContent = value;
    bindEdit(n, (key, v, node) => save.current(v, node));
  }, []);
  useLayoutEffect(() => {
    const n = ref.current;
    if (document.activeElement !== n && n._saved !== value) { n.textContent = value; n._saved = value; }
  }, [value]);
  return createElement(as, { ref, className, "data-edit": "v", "data-ph": ph, ...(max ? { "data-max": max } : {}), ...(multi ? { "data-multi": "" } : {}), ...rest });
}

/* 外面这层 span 不占布局（display: contents），里面的 SVG 照样吃得到 .sigil 之类的样式 */
export const Raw = ({ html, as = "span", ...rest }) => createElement(as, { style: { display: "contents" }, ...rest, dangerouslySetInnerHTML: { __html: html } });
