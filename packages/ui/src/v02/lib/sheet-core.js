/* 点纸外面收起（浮层 overlay.tsx 的每张纸都挂它；拆出来是为了在 node 里测，见 test/sheet.test.mjs）。两条规矩：
   - 按下和松开都在底上才算点了外面。在纸里按下、拖到外面松开（选字时常这样），浏览器把 click 记在两处共同的祖先，也就是底上，不算。
   - 开纸时说了写下的要留着（keep，比如新建活动）：改过填的东西以后点外面就不收起，只认纸上「取消」「完成」这类 data-close 的键，
     手机上点空白处收键盘，不会把写了一半的字一起收走（#60）。搜索框只是筛选，不算改过；data-close 的链接（带 href，比如「前往配置」）会跳走，
     不算能收起的键；纸上没有能收起的键时照旧点外面收起，不会关不掉。别的纸照旧点外面收起。 */

/** @param {HTMLElement} wrap 纸的底（.sheet-wrap） @param {() => void} close @param {{ keep?: boolean }} [opts] */
export function backdrop(wrap, close, { keep = false } = {}) {
  /** @type {EventTarget | null} */
  let down = null, edited = false;
  wrap.addEventListener("pointerdown", (e) => { down = e.target; });
  wrap.addEventListener("input", (e) => { if (!(/** @type {HTMLElement} */ (e.target)).matches('input[type="search"]')) edited = true; });
  wrap.addEventListener("click", (e) => {
    const t = /** @type {HTMLElement} */ (e.target), from = down;
    down = null;
    if (t.closest("[data-close]")) return close();
    if (t !== wrap || from !== wrap) return;
    if (keep && edited && wrap.querySelector("[data-close]:not([href])")) return;
    close();
  });
}
