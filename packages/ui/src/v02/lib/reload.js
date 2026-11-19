/* 代码没载上时重新载入这一页：应用的分块取不到——网络一时断了，或者服务器上换了新版、旧的分块已经清掉。
   浏览器记着载不上的模块，这一页里再 import 一遍还是失败，只能整页重来；重来之前先让 service worker 问一声服务器有没有新版，
   有就等它装好、接手（最多半分钟），不然重来还是那个存着的旧首页、还是取不到那几块。
   - reload(true)：自己发现的（main.ts 听的 vite:preloadError，应用和界面的分块都经它载）。没网不做；
     一个标签页一分钟最多一次，重来以后还是载不上就停在那里（应用那一页留着「重新载入」），不会一直刷。
   - reload()：人点的，总是做。 */
// @ts-check
const STAMP = "sibian-os:reloaded";
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** @type {Promise<void> | null} */
let going = null;

/** 这句报错是不是代码的分块没载上（Chrome、Safari、Firefox 各自的说法，和 Vite 预载样式的说法） @param {unknown} why */
export const loadFailed = (why) => /dynamically imported module|Importing a module script failed|Unable to preload CSS|module script/i.test(String(why || ""));

/** @param {boolean} [auto] */
export function reload(auto = false) {
  if (going) return going;
  try {
    if (auto && (!navigator.onLine || Date.now() - Number(sessionStorage.getItem(STAMP) || 0) < 60000)) return Promise.resolve();
    sessionStorage.setItem(STAMP, String(Date.now()));
  } catch (e) {
    if (auto) return Promise.resolve();     // 记不下来就不自己刷：保证不会一直刷
  }
  return (going = fresh().catch(() => {}).then(() => location.reload()));
}

/** 记下一次没成的载入（服务、应用的分块：system/apps-core.js；应用界面的分块：lib/live.jsx 的 later）。
    分块没载上、页面已经在重新载入（reload 动了手，这一页就要换掉）：这一次有人管，记 warn。
    没在重新载入的（自己发现的一分钟内第二次、没网）没人管，是 error；别的错一律 error。
    Vite 先派发 vite:preloadError（main.ts 在那里调 reload(true)）再把错抛出来，所以走到这里时要不要重新载入已经定了。
    @param {unknown} why */
export const reportFailed = (why) => (loadFailed(why) && going ? console.warn(why) : console.error(why));

/* 让 service worker 去查新版；查到了就等它接手 */
async function fresh() {
  const sw = navigator.serviceWorker, was = sw?.controller;
  if (!was) return;
  const reg = await sw.getRegistration();
  if (!reg) return;
  await Promise.race([reg.update().catch(() => {}), sleep(10000)]);
  const next = reg.installing || reg.waiting || (reg.active !== was ? reg.active : null);
  if (!next || sw.controller !== was) return;
  await new Promise((done) => {
    const end = () => { clearTimeout(timer); done(null); };
    const timer = setTimeout(end, 30000);
    sw.addEventListener("controllerchange", end, { once: true });
    next.addEventListener("statechange", () => { if (next.state === "redundant") end(); });
  });
}
