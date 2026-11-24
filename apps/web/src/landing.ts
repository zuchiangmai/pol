/* 加载页：一个戴竹蜻蜓的人，从天上降落到这座城。照搬 V0.2（sibian-os 的 src/landing/landing.ts），只换了它读的信号。
   它不是插件——开机时插件还没起来——而是最先跑的一段独立脚本，只读页面上看得见的几样东西：
   pol 写在 <html> 上的启动进度（data-pol-boot，0 到 1；没起来时是 failed），页面画出来了没有（data-pol-ready）。
   - 进度就是高度：插件起来一个，人就往下落一截，城里就多亮一些窗；广场上的十二座神坛一座座点亮。
   - 这台设备上有旧版本的钥匙时才有开户页：人先悬在城上空，钥匙还没亮；挑好钥匙，钥匙亮起来，才开始往下落。新设备上身份是悄悄生成的，不停。
   - 桌面一出来，人落在广场正中（十二神坛，全城里程的起点），三道涟漪从落点散开，镜头推进广场，整座城淡成桌面。
   - 城长什么样见 where()；天色跟着本地时间走，深色模式就是夜里。
   - pol 报了没起来（data-pol-boot 是 failed），这一页立刻让开，露出页面上的报告。
   - 直接打开某个应用的地址时不放这一段：只铺一层那个应用的底色，应用出来就淡出（见最底下的 quiet）。
   - 打开一个人的网站（/@名字）时也不放：只铺一层纸色，网站出来就淡出。那是这个人的页面，不是城的（负责人 2026-11-22）。
   竹蜻蜓是民间的竹制玩具：一根竹杆、一片桨，手一搓就飞。 */

/* 多语言：这个文件会被内联进 index.html（见 vite.config.ts 的 landingIn），不能 import 别的模块。
   译文从 lib/i18n.js 记在这台设备上的那份里取（sibian-os:l10n），编号和 i18n.js 的 hashId 同一个算法；
   第一次来、还没记过就是原文。i18n.js 换了译文会发一个 sibian:l10n 事件，这里跟着重读 */
let DICT: Record<string, [string, string]> = {};
/* 第一次来、这台设备上还没存译文：用构建时写进页面的这几句（vite.config.ts 的 landingWords），照人选的语言、没选过就照浏览器的语言挑。
   简体就是原文；繁体（台湾）zh-Hant，香港、澳门先看 zh-Hant-HK 再看 zh-Hant；别的按语言的前一段（de-DE → de） */
const bootDict = (): Record<string, [string, string]> => {
  const all = (globalThis as { __sibianLanding?: Record<string, Record<string, [string, string]>> }).__sibianLanding;
  if (!all) return {};
  let want: string[] = [];
  try {
    const v = JSON.parse(localStorage.getItem("sibian-os:langs") || "null");
    if (Array.isArray(v)) want = v;
  } catch {
    /* 没选过 */
  }
  if (!want.length) want = [...(navigator.languages?.length ? navigator.languages : [navigator.language || ""])];
  for (const tag of want) {
    const low = String(tag).toLowerCase();
    if (/^zh(-hans|-cn|-sg|-my)?$|^zh-hans-/.test(low)) return {};
    if (/^zh-(hk|mo)|^zh-hant-(hk|mo)/.test(low)) return { ...all["zh-Hant"], ...all["zh-Hant-HK"] };
    if (/^zh-(hant|tw)/.test(low)) return all["zh-Hant"] || {};
    const base = low === "en-xa" ? "en" : (low.split("-")[0] ?? low);
    if (all[base]) return all[base];
  }
  return {};
};
const readDict = () => {
  /* i18n.js 另存的一小份（只有 os 域）；旧版只存了整本，才去整本里找 */
  try {
    const small = localStorage.getItem("sibian-os:l10n-os");
    DICT = small ? JSON.parse(small) : JSON.parse(localStorage.getItem("sibian-os:l10n") || "null")?.dict?.os || {};
  } catch {
    DICT = {};
  }
  if (!Object.keys(DICT).length) DICT = bootDict();
};
readDict();
addEventListener("sibian:l10n", readDict);
function hashId(src: string, ctx = "") {
  const s = ctx ? `${ctx}\u0004${src}` : src;
  let h1 = 0xdeadbeef,
    h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}
/* 这一页的字只有 {city} 这种简单的占位符。中文里汉字和拉丁字母、数字挨着的地方空一格（「我下到 4Seas」） */
const HAN = "\u3400-\u9fff\uf900-\ufaff";
const spaced = (s: string) =>
  s.replace(new RegExp(`([${HAN}])([A-Za-z0-9])`, "g"), "$1 $2").replace(new RegExp(`([A-Za-z0-9])([${HAN}])`, "g"), "$1 $2");
const t = (src: string, v: Record<string, unknown> = {}) => {
  const hit = DICT[hashId(src, typeof v.$ctx === "string" ? v.$ctx : "")];
  const out = (hit ? hit[0] : src).replace(/\{(\w+)\}/g, (m, k) => (v[k] == null ? m : String(v[k])));
  return !hit || String(hit[1]).startsWith("zh") ? spaced(out) : out;
};
/* 这个应用叫什么：网页标题、加到 iPhone 主屏时的名字。中文是「城」，别的语言是 Polis（装到桌面的清单由服务器按浏览器语言给，见 server/handler.py） */
{
  const name = t("城", { $ctx: "这个应用的名字：网页标题、加到手机主屏时的名字；别的语言用 Polis" });
  document.title = name;
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", name);
}
/* 性能的时间标记：加载页开始画、让开（sibian:landing、sibian:landed，见 market/clock/src/client/perf.ts） */
const mark = (name: string) => {
  try {
    performance.mark(`sibian:${name}`);
  } catch {
    /* 老浏览器没有 */
  }
};
const TAU = Math.PI * 2,
  DEG = Math.PI / 180;
const CLAY = "#C8643C",
  SEA = "#2E6FA6",
  SEA_LIGHT = "#9CC3E6",
  BRONZE = "#C9A45C",
  BRONZE_DARK = "#8C6A2E",
  OLIVE_LIGHT = "#B8C98A";

/* 十座公共建筑对应十个内置应用，颜色取自各应用 manifest.js（src/apps/<id>/）里的图标底色：落地以后，其中几座就是桌面上的图标；
   身份、工坊、日志、市政厅也在城里，只是不画在桌面上；卫城是大使馆 */
const PUBLIC: { kind: string; c: string }[] = [
  { kind: "tholos", c: "#2A3B33" }, // 市政厅
  { kind: "stele", c: "#DCE3E8" }, // 日志
  { kind: "stoa", c: "#C8643C" }, // 工坊
  { kind: "temple", c: "#E8DCC2" }, // 档案馆
  { kind: "house", c: "#D8A444" }, // 花园
  { kind: "twin", c: "#1F6F6B" }, // 友人
  { kind: "theatre", c: "#4E1F2B" }, // 活动
  { kind: "gate", c: "#1D3B6A" }, // 护照
  { kind: "acropolis", c: "#4B5A2A" }, // 大使馆
  { kind: "seal", c: "#12263A" }, // 身份
];

interface Palette {
  night: boolean;
  sky: [string, string, string];
  sun: string;
  cloud: string;
  cloudA: number;
  hills: [string, string];
  sea: string;
  land: string;
  rim: string;
  ring: string;
  marble: string;
  shade: string;
  win: string;
  lit: string;
  mark: string;
  line: string;
}
const DAY: Palette = {
  night: false,
  sky: ["#BCD6EA", "#E3EDF2", "#F6F3EC"],
  sun: "#FFF6DC",
  cloud: "#FFFFFF",
  cloudA: 0.8,
  hills: ["#C9D7DF", "#B3C6D1"],
  sea: "#A9CBE0",
  land: "#EDE7DA",
  rim: "#D6CFC2",
  ring: "rgba(46,111,166,.16)",
  marble: "#F2EFE8",
  shade: "#D6CFC2",
  win: "#C9CFD3",
  lit: "#F2C45A",
  mark: "#14202B",
  line: "#14202B",
};
const DAWN: Palette = {
  ...DAY,
  sky: ["#8EA7CA", "#EAC6B6", "#F8E4D3"],
  sun: "#FFD7A3",
  cloud: "#FCE6DA",
  cloudA: 0.75,
  hills: ["#CDB9B7", "#B9A3A6"],
  sea: "#B3BCCF",
  land: "#EEE0CF",
  rim: "#D8C8B8",
  marble: "#F3ECE3",
  shade: "#D8C8B8",
  win: "#CBBFB5",
  lit: "#F5B860",
};
const DUSK: Palette = {
  ...DAY,
  sky: ["#26345C", "#A86A68", "#EDB684"],
  sun: "#FFC47E",
  cloud: "#F1C0A8",
  cloudA: 0.6,
  hills: ["#8E6F7C", "#6F5A6B"],
  sea: "#6D6E8E",
  land: "#D9C1AC",
  rim: "#B99A87",
  ring: "rgba(46,111,166,.22)",
  marble: "#EADCCD",
  shade: "#B99A87",
  win: "#A88F84",
  lit: "#FFD27A",
  mark: "#F6E7DA",
  line: "#2B1F24",
};
const NIGHT: Palette = {
  night: true,
  sky: ["#04070D", "#0A1523", "#16263A"],
  sun: "#E8EEF7",
  cloud: "#1C2A3E",
  cloudA: 0.55,
  hills: ["#101C2B", "#0C1622"],
  sea: "#0E1E31",
  land: "#0F1924",
  rim: "#0A121B",
  ring: "rgba(143,193,234,.14)",
  marble: "#1E2B3A",
  shade: "#152130",
  win: "#1A2634",
  lit: "#F2C45A",
  mark: "#E6EDF3",
  line: "#C9D5E2",
};
function palette(): Palette {
  if (matchMedia("(prefers-color-scheme: dark)").matches) return NIGHT;
  const d = new Date(),
    h = d.getHours() + d.getMinutes() / 60;
  return h < 5 || h >= 19.5 ? NIGHT : h < 8 ? DAWN : h >= 17 ? DUSK : DAY;
}

/* 这台设备的种子和来过几次：只是装饰，存不下就当第一次来 */
function remember(key: string, next: (old: string | null) => string): string {
  let old: string | null = null;
  try {
    old = localStorage.getItem(key);
  } catch {
    /* 读不到偏好，按第一次来 */
  }
  const v = next(old);
  try {
    localStorage.setItem(key, v);
  } catch {
    /* 存不下，下次还当第一次来 */
  }
  return v;
}
const RETRY = "sibian-os:boot-retry";
const QUIET_BOOT = "pol:quiet-boot";
/* 同一标签页内切换账户、退出登录或新建身份切库重载时，跳过竹蜻蜓降落动画：读一次即清，不影响之后手动刷新 */
function takeQuietBoot(): boolean {
  try {
    if (sessionStorage.getItem(QUIET_BOOT) !== "1") return false;
    sessionStorage.removeItem(QUIET_BOOT);
    return true;
  } catch {
    return false;
  }
}
/* 开机失败多半是网络一时抖了一下（某个分块没下载下来）：这一次打开里自动重来一次；再失败，就把页面上的报告留给人看。
   从首页来的（run）和直接打开应用地址的（quiet）一样；开起来了就把记号擦掉，下次失败还能再重来一次 */
/* 回这一次会不会重来 */
function retryOnce(): boolean {
  let again = false;
  try {
    again = sessionStorage.getItem(RETRY) === "1";
    sessionStorage.setItem(RETRY, "1");
  } catch {
    again = true;
  }
  if (!again) setTimeout(() => location.reload(), 600);
  return !again;
}
const booted = () => {
  try {
    sessionStorage.removeItem(RETRY);
  } catch {
    /* 存不下就算了 */
  }
};
/* 入口脚本（index.html 里带 src 的 module，连同它 import 的分块）没下载下来，浏览器在那个 <script> 上报 error，页面就起不来，
   这一页会一直铺着、写「网络较慢」。和 pol 报没起来一样，自动重来一次。
   这段内联在入口前面，按文档顺序先跑：入口报 error 的时候这里已经在听了。
   留一句话，查得到是哪一次、哪个文件：重来的记 warn（有人管了），这一次打开里已经重来过、不再重来的记 error；
   说法要让 src/lib/reload.js 的 loadFailed 认得（端到端把认得的 warn 记成「页面自己重新载入补救」） */
for (const s of document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')) {
  s.addEventListener(
    "error",
    () => {
      const why = `Entry module script failed to load: ${s.src}`;
      if (retryOnce()) console.warn(why);
      else console.error(why);
    },
    { once: true },
  );
}
const SEED = Number(remember("sibian-os:city-seed", (o) => o || String(1 + Math.floor(Math.random() * 2 ** 30))));
const VISITS = Number(remember("sibian-os:visits", (o) => String(Number(o || 0) + 1)));
/* 今天第一次打开：降落完整放一遍（字幕读得完）；同一天再打开就短一些，但也停够一眼看清城名 */
let lastDay = "";
remember("sibian-os:landed-day", (o) => {
  lastDay = o || "";
  return new Date().toDateString();
});
const FIRST_TODAY = VISITS === 1 || lastDay !== new Date().toDateString();

/* 要落到哪座城。在一座城里（src/system/city.js 记下的），种子就是城的指纹：同一座城在每个居民眼里长得一样，
   居民、活动、频道越多，盖得越满。还没有城的时候，是这台设备自己的那座城，每回来一次多盖一栋楼。 */
interface Where {
  seed: number;
  grow: number;
  name: string;
  device: boolean;
}
type Spot = { id?: string; name?: string; size?: number; members?: number; home?: boolean } | null;
const readJson = (key: string): any => {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
};
/* 门口（src/system/city.js 问服务器记下的）：这个地址是哪座城（<短名>.<服务器>），门口公开了哪几座。
   先看这个地址是哪座城，再看本人是不是住在这个域名归的城里，再看上次在哪座城，都没有就是门口唯一公开的那一座 */
/* 城的地址（/visit/<城号前 16 位>，城的域名、短名子域名转过来的）：就是那座城 */
const VISIT = /^\/(?:passport\/)?visit\/([0-9a-f]{16})/.exec(location.pathname)?.[1] || "";
/* 一定去的：城的地址指着的那座、短名子域名的那座；住在这里或者还没有城的人去的：这个域名归的那座（home）；没有城时才去的：门口唯一公开的那座 */
const forced = (d: any): Spot =>
  VISIT ? d?.cities?.find((c: any) => String(c.id).startsWith(VISIT)) || (d?.home?.id?.startsWith(VISIT) ? d.home : null) : d?.here || null;
const soft = (d: any): Spot => (VISIT ? null : d?.home || (d?.cities?.length === 1 ? d.cities[0] : null));
/* 点邀请、参观、申请链接来的，地址里写着城号的策展、大使馆：进链接里的那座，不按主域名落（和 src/system/city.js 的 LED、POINTED 同一套） */
const LED =
  /^\/(?:passport\/)?(?:join|visit|apply)\//.test(location.pathname) ||
  /^\/passport\/[0-9a-f]{64}\/apply/.test(location.pathname) ||
  /^\/(?:curate|embassy)\/[0-9a-f]{64}/.test(location.pathname);
/* pol 记下的城（apps/web/src/main.ts 的 CITY_KEPT）：{did, name}，问过主机的 pol-city 才有。这台主机只开这一座城 */
const polCity = (): { did: string; name: string } | null => {
  const c = readJson("pol.city");
  return c && typeof c.did === "string" ? { did: c.did, name: typeof c.name === "string" ? c.name : "" } : null;
};
/* pol 的城号是 DID，不是 V0.2 的十六进制城号：种子取它的 FNV-1a 散列，同一座城在每台设备上长得一样 */
const seedOf = (id: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return (h | 1) >>> 0;
};
/* pol 的城在 28 栋民居之外再盖几栋（0 到 60，见 build 里的 take）。pol 记下的城只有 DID 和名字，
   没有 V0.2 门口给的居民、活动、频道数，先一律画一座中等的城：不按这台设备来过几次，同一座城在每个居民眼里才一样。
   pol.city 记下居民数以后，照 V0.2 按人数算（居民数 × 3，最多 60），这一句就去掉 */
const cityGrow = (): number => 20;
function where(): Where {
  /* pol 记下的城在先；还没记过的（从 V0.2 升上来、头一回开 pol 的设备）才看 V0.2 记下的门口 */
  const kept = polCity();
  if (kept) return { seed: seedOf(kept.did), grow: cityGrow(), name: kept.name, device: false };
  const door = readJson("sibian-os:door"),
    now: Spot = readJson("sibian-os:city-now");
  const only: Spot = soft(door);
  const here: Spot = forced(door);
  /* 上次记下本人住在主域名归的城里（city.js 的 remember 写的 home）：这一次会先落在它（city-core.js 的 landAt），就写它，不写上次停的那座 */
  const home: Spot = !here && !LED && now?.home && door?.home?.id ? (now.id === door.home.id ? now : door.home) : null;
  const c: Spot = here ? (now?.id === here.id ? now : here) : home || (now?.id ? now : only);
  if (c && typeof c.id === "string" && /^[0-9a-f]{8}/.test(c.id)) {
    return {
      seed: (parseInt(c.id.slice(0, 8), 16) | 1) >>> 0,
      grow: Math.min(60, Number(c.size ?? (c.members || 0) * 3) || 0),
      name: String(c.name || ""),
      device: false,
    };
  }
  return { seed: SEED, grow: VISITS, name: "", device: true };
}

function rng(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ease = {
  out: (k: number) => 1 - (1 - k) ** 3,
  inOut: (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2),
  in: (k: number) => k * k * k,
};
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

interface Win {
  x: number;
  y: number;
  w: number;
  h: number;
  t: number;
}
interface Building {
  x: number;
  y: number;
  s: number;
  kind: string;
  c: string;
  w: number;
  h: number;
  phase: number;
  wins: Win[];
  garden: number[];
  pub: boolean;
}
interface Cloud {
  x: number;
  y: number;
  s: number;
  v: number;
  parts: [number, number, number][];
}
interface Scene {
  W: number;
  H: number;
  unit: number;
  horizon: number;
  cx: number;
  cy: number;
  R: number;
  tilt: number;
  buildings: Building[];
  clouds: Cloud[];
  stars: [number, number, number, number][];
  hills: [number, number][][];
  shimmer: [number, number, number][];
  birds: [number, number, number][];
}

/* 地面上的一点：半径 r、方位 a（弧度，π/2 朝着看的人），透视压扁成椭圆 */
function ground(sc: Scene, r: number, a: number) {
  return { x: sc.cx + r * Math.cos(a), y: sc.cy + r * Math.sin(a) * sc.tilt };
}

function build(W: number, H: number, at: Where): Scene {
  const portrait = H > W;
  const horizon = H * (portrait ? 0.4 : 0.47);
  const tilt = portrait ? 0.55 : 0.34;
  const band = H * 0.025;
  const R = Math.min(W * (portrait ? 0.62 : 0.46), (H * 0.97 - horizon - band) / (2.4 * tilt));
  const sc: Scene = {
    W,
    H,
    unit: R / 260,
    horizon,
    cx: W / 2,
    cy: horizon + band + R * tilt * 1.2,
    R,
    tilt,
    buildings: [],
    clouds: [],
    stars: [],
    hills: [],
    shimmer: [],
    birds: [],
  };
  const r = rng(at.seed);
  const depthScale = (y: number) => sc.unit * (0.62 + 0.62 * clamp((y - (sc.cy - R * tilt)) / (2 * R * tilt)));

  const place = (rad: number, a: number, kind: string, c: string, pub: boolean) => {
    const p = ground(sc, rad, a),
      s = depthScale(p.y) * (pub ? 1.35 : 1);
    const outer = rad / R;
    const b: Building = { x: p.x, y: p.y, s, kind, c, pub, phase: r() * TAU, w: 0, h: 0, wins: [], garden: [] };
    if (kind === "tower") {
      b.w = (9 + r() * 9) * s;
      b.h = (30 + r() * 78) * s * (0.7 + 0.6 * outer);
      const cols = Math.max(2, Math.round(b.w / (4.4 * s))),
        rows = Math.floor((b.h - 8 * s) / (6.2 * s));
      const cw = b.w / cols;
      for (let i = 0; i < rows; i++) {
        if (i % 5 === 3) {
          b.garden.push(b.y - 5 * s - i * 6.2 * s);
          continue;
        }
        for (let j = 0; j < cols; j++) {
          b.wins.push({ x: b.x - b.w / 2 + j * cw + cw * 0.27, y: b.y - 6 * s - i * 6.2 * s - 3 * s, w: cw * 0.46, h: 3 * s, t: r() });
        }
      }
    } else {
      b.w = (kind === "stoa" ? 44 : kind === "theatre" ? 40 : 22) * s;
      b.h = (kind === "sail" ? 34 + r() * 30 : kind === "leaf" ? 22 + r() * 10 : 26) * s;
    }
    sc.buildings.push(b);
  };

  /* 公共建筑均匀围着广场，正前方正好落在两座之间，留一道缺口好看见落点 */
  PUBLIC.forEach((p, i) => {
    place(R * 0.37, (-90 + (i + 0.5) * (360 / PUBLIC.length)) * DEG, p.kind, p.c, true);
  });

  /* 住宅和塔：先按种子排好全部地块，再按来过几次取前面那些——城只会长，不会重排 */
  const lots: { rad: number; a: number; kind: string }[] = [];
  [0.53, 0.67, 0.81, 0.95].forEach((rf, k) => {
    const n = [10, 14, 18, 22][k] ?? 10;
    for (let i = 0; i < n; i++) {
      const a = ((i + r() * 0.7) / n) * TAU + k * 0.37;
      const q = r(),
        kind = q < 0.58 ? "tower" : q < 0.72 ? "sail" : q < 0.86 ? "leaf" : "shrine";
      const rad = R * rf * (0.97 + r() * 0.06);
      const front = Math.abs((((a % TAU) + TAU) % TAU) - Math.PI / 2) < 0.2;
      if (!front) lots.push({ rad, a, kind });
    }
  });
  const order = lots.map((l, i) => ({ l, k: r(), i })).sort((a, b) => a.k - b.k);
  const take = Math.min(order.length, 28 + at.grow);
  for (const { l } of order.slice(0, take)) place(l.rad, l.a, l.kind, "", false);
  sc.buildings.sort((a, b) => a.y - b.y);

  for (let i = 0; i < 8; i++) {
    const parts: [number, number, number][] = [];
    const n = 4 + Math.floor(r() * 4);
    for (let j = 0; j < n; j++) parts.push([(j - n / 2) * 14 + r() * 8, -r() * 10, 10 + r() * 12]);
    sc.clouds.push({ x: r() * W, y: horizon * (0.1 + r() * 0.62), s: (0.6 + r() * 0.9) * Math.max(1, sc.unit), v: 3 + r() * 7, parts });
  }
  for (let i = 0; i < 120; i++) sc.stars.push([r() * W, r() * horizon * 0.92, 0.5 + r() * 1.2, r() * TAU]);
  /* 远处的两层山：几条正弦叠起来，够像了 */
  for (const hh of [0.09, 0.05]) {
    const p1 = r() * TAU,
      p2 = r() * TAU,
      p3 = r() * TAU,
      pts: [number, number][] = [];
    for (let x = -10; x <= W + 20; x += 10) {
      const n = (Math.sin(x * 0.006 + p1) + 0.5 * Math.sin(x * 0.017 + p2) + 0.25 * Math.sin(x * 0.041 + p3)) / 1.75;
      pts.push([x, horizon - (0.35 + 0.65 * (n * 0.5 + 0.5)) * H * hh]);
    }
    sc.hills.push(pts);
  }
  for (let i = 0; i < 70; i++) sc.shimmer.push([r() * W, horizon + r() * (H - horizon), r() * TAU]);
  for (let i = 0; i < 4; i++) sc.birds.push([r() * W, horizon * (0.28 + r() * 0.25), r() * TAU]);
  return sc;
}

/* ---------- 画：天、海、岛、城 ---------- */

function sky(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number) {
  const gr = g.createLinearGradient(0, 0, 0, sc.horizon);
  gr.addColorStop(0, P.sky[0]);
  gr.addColorStop(0.62, P.sky[1]);
  gr.addColorStop(1, P.sky[2]);
  g.fillStyle = gr;
  g.fillRect(0, 0, sc.W, sc.horizon + 2);
  if (P.night) {
    for (const [x, y, s, ph] of sc.stars) {
      g.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.9 + ph));
      g.fillStyle = "#DDE7F3";
      g.fillRect(x, y, s, s);
    }
    g.globalAlpha = 1;
  }
  /* 太阳，夜里是一弯月亮 */
  const sx = P.night ? sc.W * 0.22 : sc.W * 0.78,
    sy = sc.horizon * (P.night ? 0.28 : 0.34),
    sr = 20 * Math.max(1, sc.unit);
  const halo = g.createRadialGradient(sx, sy, sr * 0.6, sx, sy, sr * 4);
  halo.addColorStop(0, P.night ? "rgba(232,238,247,.18)" : "rgba(255,246,220,.55)");
  halo.addColorStop(1, "rgba(255,246,220,0)");
  g.fillStyle = halo;
  g.fillRect(sx - sr * 4, sy - sr * 4, sr * 8, sr * 8);
  g.fillStyle = P.sun;
  g.beginPath();
  g.arc(sx, sy, sr, 0, TAU);
  g.fill();
  if (P.night) {
    g.fillStyle = P.sky[0];
    g.beginPath();
    g.arc(sx + sr * 0.45, sy - sr * 0.2, sr * 0.9, 0, TAU);
    g.fill();
  }
}

function clouds(g: CanvasRenderingContext2D, sc: Scene, P: Palette, dt: number) {
  for (const c of sc.clouds) {
    c.x += c.v * dt;
    if (c.x - 90 * c.s > sc.W) c.x = -90 * c.s;
    g.globalAlpha = P.cloudA * (0.55 + 0.45 * (c.y / sc.horizon));
    g.fillStyle = P.cloud;
    g.beginPath();
    for (const [dx, dy, rr] of c.parts) {
      g.moveTo(c.x + dx * c.s + rr * c.s, c.y + dy * c.s);
      g.arc(c.x + dx * c.s, c.y + dy * c.s, rr * c.s, 0, TAU);
    }
    g.fill();
  }
  g.globalAlpha = 1;
}

function birds(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number, dt: number) {
  if (P.night) return;
  g.strokeStyle = P.mark;
  g.globalAlpha = 0.45;
  g.lineWidth = 1.2;
  for (const b of sc.birds) {
    b[0] += 14 * dt;
    if (b[0] > sc.W + 30) b[0] = -30;
    const y = b[1] + Math.sin(t * 0.7 + b[2]) * 6,
      f = Math.sin(t * 7 + b[2]) * 3;
    g.beginPath();
    g.moveTo(b[0] - 5, y - f);
    g.lineTo(b[0], y);
    g.lineTo(b[0] + 5, y - f);
    g.stroke();
  }
  g.globalAlpha = 1;
}

function seaAndIsland(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number) {
  sc.hills.forEach((pts, i) => {
    g.fillStyle = P.hills[i] ?? P.hills[0];
    g.beginPath();
    g.moveTo(-10, sc.horizon + 2);
    for (const [x, y] of pts) g.lineTo(x, y);
    g.lineTo(sc.W + 20, sc.horizon + 2);
    g.fill();
  });
  g.fillStyle = P.sea;
  g.fillRect(0, sc.horizon, sc.W, sc.H - sc.horizon);
  g.fillStyle = P.night ? "rgba(143,193,234,.25)" : "rgba(255,255,255,.55)";
  for (const [x, y, ph] of sc.shimmer) {
    const a = Math.sin(t * 1.3 + ph);
    if (a < 0.2) continue;
    g.globalAlpha = a * 0.9;
    g.fillRect(x, y, 6 + 10 * ((y - sc.horizon) / (sc.H - sc.horizon)), 1);
  }
  g.globalAlpha = 1;
  const { cx, cy, R, tilt } = sc;
  g.fillStyle = P.rim;
  g.beginPath();
  g.ellipse(cx, cy + 7 * sc.unit, R * 1.2, R * tilt * 1.2, 0, 0, TAU);
  g.fill();
  g.fillStyle = P.land;
  g.beginPath();
  g.ellipse(cx, cy, R * 1.2, R * tilt * 1.2, 0, 0, TAU);
  g.fill();
  /* 街道：一圈圈环路和十二条放射大道 */
  g.strokeStyle = P.ring;
  g.lineWidth = 1;
  for (const rf of [0.22, 0.45, 0.6, 0.74, 0.88, 1.05]) {
    g.beginPath();
    g.ellipse(cx, cy, R * rf, R * rf * tilt, 0, 0, TAU);
    g.stroke();
  }
  g.globalAlpha = 0.6;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + 15 * DEG,
      p = ground(sc, R * 0.22, a),
      q = ground(sc, R * 1.12, a);
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.lineTo(q.x, q.y);
    g.stroke();
  }
  g.globalAlpha = 1;
  /* 广场 */
  g.fillStyle = P.night ? "#162230" : "#F7F4EC";
  g.beginPath();
  g.ellipse(cx, cy, R * 0.22, R * 0.22 * tilt, 0, 0, TAU);
  g.fill();
  g.strokeStyle = P.shade;
  g.stroke();
  g.fillStyle = CLAY;
  g.beginPath();
  g.ellipse(cx, cy, 3.2 * sc.unit, 3.2 * sc.unit * tilt, 0, 0, TAU);
  g.fill();
}

/* 街上的光：环路上跑的车流，城醒得越多跑得越多 */
function traffic(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number, p: number) {
  const n = Math.floor(6 + 30 * p);
  for (let i = 0; i < n; i++) {
    const rf = [0.45, 0.6, 0.74, 0.88][i % 4] ?? 0.45,
      dir = i % 2 ? 1 : -1;
    const a0 = i * 2.39996 + t * dir * (0.12 + 0.05 * (i % 3));
    g.fillStyle = i % 3 ? (P.night ? SEA_LIGHT : SEA) : P.lit;
    for (let k = 0; k < 4; k++) {
      const q = ground(sc, sc.R * rf, a0 - dir * k * 0.018);
      g.globalAlpha = (1 - k / 4) * (P.night ? 0.95 : 0.6);
      g.beginPath();
      g.arc(q.x, q.y, 1.4 * sc.unit * (1 - k * 0.15), 0, TAU);
      g.fill();
    }
  }
  g.globalAlpha = 1;
}

/* 十二神坛：插件起来一个亮一座，刚亮的那一下有一道光柱 */
function altars(g: CanvasRenderingContext2D, sc: Scene, P: Palette, lit: number[], now: number) {
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU - Math.PI / 2,
      q = ground(sc, sc.R * 0.16, a),
      u = sc.unit;
    const litAt = lit[i] ?? 0;
    const on = litAt > 0,
      age = on ? (now - litAt) / 900 : 0;
    g.fillStyle = P.night ? "#26384C" : "#E4DCCB";
    g.fillRect(q.x - 2.4 * u, q.y - 4 * u, 4.8 * u, 4 * u);
    if (!on) continue;
    const pulse = 1 + 1.6 * Math.max(0, 1 - age);
    const glow = g.createRadialGradient(q.x, q.y - 4 * u, 0, q.x, q.y - 4 * u, 10 * u * pulse);
    glow.addColorStop(0, "rgba(242,196,90,.75)");
    glow.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = glow;
    g.fillRect(q.x - 10 * u * pulse, q.y - 14 * u * pulse, 20 * u * pulse, 20 * u * pulse);
    const beam = g.createLinearGradient(0, q.y - 4 * u, 0, q.y - 4 * u - 70 * u * pulse);
    beam.addColorStop(0, `rgba(242,196,90,${0.45 * Math.min(1, pulse - 0.6)})`);
    beam.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = beam;
    g.fillRect(q.x - 1.2 * u, q.y - 4 * u - 70 * u * pulse, 2.4 * u, 70 * u * pulse);
    g.fillStyle = P.lit;
    g.fillRect(q.x - 1.3 * u, q.y - 5.5 * u, 2.6 * u, 1.8 * u);
  }
}

function building(g: CanvasRenderingContext2D, b: Building, P: Palette, t: number, p: number) {
  const { x, y, s, w, h } = b;
  switch (b.kind) {
    case "tower": {
      g.fillStyle = P.marble;
      g.fillRect(x - w / 2, y - h, w, h);
      g.fillStyle = P.shade;
      g.fillRect(x + w * 0.16, y - h, w * 0.34, h);
      g.fillRect(x - w * 0.36, y - h - 3 * s, w * 0.72, 3 * s);
      g.fillStyle = OLIVE_LIGHT;
      for (const gy of b.garden) g.fillRect(x - w / 2 - 1.5 * s, gy - 2.4 * s, w + 3 * s, 2.4 * s);
      g.fillStyle = P.win;
      g.beginPath();
      for (const wi of b.wins) if (wi.t >= p) g.rect(wi.x, wi.y, wi.w, wi.h);
      g.fill();
      g.fillStyle = P.lit;
      g.beginPath();
      for (const wi of b.wins) if (wi.t < p) g.rect(wi.x, wi.y, wi.w, wi.h);
      g.fill();
      g.strokeStyle = P.shade;
      g.lineWidth = Math.max(0.6, 0.8 * s);
      g.beginPath();
      g.moveTo(x, y - h - 3 * s);
      g.lineTo(x, y - h - 12 * s);
      g.stroke();
      if (P.night && Math.sin(t * 3 + b.phase) > 0.6) {
        g.fillStyle = "#F08A78";
        g.fillRect(x - s, y - h - 13 * s, 2 * s, 2 * s);
      }
      return;
    }
    case "sail": {
      g.strokeStyle = P.shade;
      g.lineWidth = Math.max(0.8, s);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y - h);
      g.stroke();
      const open = Math.abs(Math.cos(t * 1.4 + b.phase));
      g.strokeStyle = P.night ? "#8FA8C2" : "#FFFFFF";
      g.lineWidth = Math.max(1, 1.6 * s);
      g.beginPath();
      g.ellipse(x, y - h * 0.78, Math.max(0.6, 7 * s * open), h * 0.2, 0, 0, TAU);
      g.stroke();
      return;
    }
    case "leaf": {
      g.strokeStyle = P.shade;
      g.lineWidth = Math.max(0.8, 1.2 * s);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y - h);
      g.stroke();
      for (let i = 0; i < 3; i++) {
        const ly = y - h + i * 6 * s,
          dir = i % 2 ? 1 : -1;
        g.fillStyle = P.night ? "#1D3550" : "#2B4867";
        g.beginPath();
        g.moveTo(x, ly);
        g.lineTo(x + dir * 9 * s, ly - 3 * s);
        g.lineTo(x + dir * 10 * s, ly + 1 * s);
        g.lineTo(x, ly + 3 * s);
        g.fill();
      }
      return;
    }
    case "shrine": {
      g.fillStyle = P.shade;
      g.fillRect(x - 10 * s, y - 2 * s, 20 * s, 2 * s);
      g.fillStyle = P.marble;
      for (let i = 0; i < 4; i++) g.fillRect(x - 8 * s + i * 5 * s, y - 12 * s, 2 * s, 10 * s);
      g.beginPath();
      g.moveTo(x - 10 * s, y - 12 * s);
      g.lineTo(x, y - 17 * s);
      g.lineTo(x + 10 * s, y - 12 * s);
      g.fill();
      return;
    }
  }
  publicBuilding(g, b, P, t);
}

/* 十座公共建筑，一个应用一座 */
function publicBuilding(g: CanvasRenderingContext2D, b: Building, P: Palette, _t: number) {
  const { x, y, s, c } = b;
  const cols = (x0: number, n: number, gap: number, top: number, fill: string) => {
    g.fillStyle = fill;
    for (let i = 0; i < n; i++) g.fillRect(x0 + i * gap, y - top, 2.2 * s, top - 2 * s);
  };
  g.fillStyle = P.shade;
  g.fillRect(x - 13 * s, y - 2 * s, 26 * s, 2 * s);
  switch (b.kind) {
    case "tholos":
      cols(x - 10 * s, 6, 4 * s, 16 * s, P.marble);
      g.fillStyle = c;
      g.beginPath();
      g.ellipse(x, y - 16 * s, 12 * s, 9 * s, 0, Math.PI, TAU);
      g.fill();
      g.fillRect(x - 12 * s, y - 17 * s, 24 * s, 2 * s);
      break;
    case "stele":
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(x - 6 * s, y - 2 * s);
      g.lineTo(x - 6 * s, y - 24 * s);
      g.arc(x, y - 24 * s, 6 * s, Math.PI, TAU);
      g.lineTo(x + 6 * s, y - 2 * s);
      g.fill();
      g.fillStyle = "#2E3E4E";
      g.globalAlpha = 0.5;
      for (let i = 0; i < 5; i++) g.fillRect(x - 3.5 * s, y - 22 * s + i * 3.4 * s, 7 * s, 0.9 * s);
      g.globalAlpha = 1;
      break;
    case "stoa":
      g.fillStyle = P.shade;
      g.fillRect(x - 22 * s, y - 2 * s, 44 * s, 2 * s);
      cols(x - 20 * s, 9, 4.8 * s, 13 * s, P.marble);
      g.fillStyle = c;
      g.fillRect(x - 22 * s, y - 17 * s, 44 * s, 4 * s);
      break;
    case "temple":
      cols(x - 11 * s, 6, 4.3 * s, 15 * s, P.marble);
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(x - 13 * s, y - 15 * s);
      g.lineTo(x, y - 23 * s);
      g.lineTo(x + 13 * s, y - 15 * s);
      g.fill();
      g.strokeStyle = "#4A3620";
      g.lineWidth = Math.max(0.6, 0.7 * s);
      g.stroke();
      break;
    case "twin":
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(x - 10 * s, y - 2 * s);
      g.lineTo(x - 2 * s, y - 30 * s);
      g.lineTo(x - 1 * s, y - 2 * s);
      g.fill();
      g.fillStyle = P.marble;
      g.beginPath();
      g.moveTo(x + 10 * s, y - 2 * s);
      g.lineTo(x + 2 * s, y - 30 * s);
      g.lineTo(x + 1 * s, y - 2 * s);
      g.fill();
      break;
    case "theatre":
      g.strokeStyle = c;
      g.lineWidth = 3 * s;
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.ellipse(x, y - 3 * s, (9 + i * 6) * s, (4 + i * 3) * s, 0, Math.PI, TAU);
        g.stroke();
      }
      g.fillStyle = P.marble;
      g.fillRect(x - 6 * s, y - 4 * s, 12 * s, 2 * s);
      break;
    case "gate":
      g.fillStyle = c;
      g.fillRect(x - 11 * s, y - 24 * s, 22 * s, 22 * s);
      g.fillStyle = P.night ? "#0C1622" : "#E9E2D2";
      g.beginPath();
      g.moveTo(x - 5 * s, y - 2 * s);
      g.lineTo(x - 5 * s, y - 12 * s);
      g.arc(x, y - 12 * s, 5 * s, Math.PI, TAU);
      g.lineTo(x + 5 * s, y - 2 * s);
      g.fill();
      g.fillStyle = BRONZE;
      g.fillRect(x - 11 * s, y - 26 * s, 22 * s, 2 * s);
      break;
    case "acropolis": {
      /* 一座小山，山顶一座神庙 */
      g.fillStyle = c;
      g.beginPath();
      g.ellipse(x, y - 2 * s, 15 * s, 10 * s, 0, Math.PI, TAU);
      g.fill();
      const top = y - 11 * s;
      g.fillStyle = P.marble;
      for (let i = 0; i < 4; i++) g.fillRect(x - 7.6 * s + i * 4.4 * s, top - 9 * s, 2 * s, 9 * s);
      g.fillStyle = CLAY;
      g.beginPath();
      g.moveTo(x - 9.5 * s, top - 9 * s);
      g.lineTo(x, top - 15 * s);
      g.lineTo(x + 9.5 * s, top - 9 * s);
      g.fill();
      break;
    }
    case "house":
      /* 花园：一户人家，门半开着，夜里门里亮灯 */
      g.fillStyle = P.marble;
      g.fillRect(x - 10 * s, y - 16 * s, 20 * s, 14 * s);
      g.fillStyle = CLAY;
      g.beginPath();
      g.moveTo(x - 12 * s, y - 16 * s);
      g.lineTo(x, y - 24 * s);
      g.lineTo(x + 12 * s, y - 16 * s);
      g.fill();
      g.fillStyle = c;
      g.fillRect(x - 3.5 * s, y - 11 * s, 7 * s, 9 * s);
      g.fillStyle = P.night ? P.lit : "#F2C45A";
      g.fillRect(x - 3.5 * s, y - 11 * s, 3 * s, 9 * s);
      break;
    case "seal":
      g.fillStyle = c;
      g.fillRect(x - 6 * s, y - 34 * s, 12 * s, 32 * s);
      g.fillStyle = CLAY;
      g.beginPath();
      g.arc(x, y - 28 * s, 4.2 * s, 0, TAU);
      g.fill();
      g.strokeStyle = BRONZE;
      g.lineWidth = 1.2 * s;
      g.beginPath();
      g.arc(x, y - 28 * s, 6 * s, 0, TAU);
      g.stroke();
      break;
  }
}

/* ---------- 画：人 ---------- */

/* 一个人，头上一只竹蜻蜓。桨叶转起来时，看得见的长度随 cos 变、厚度随 sin 变，外面一圈残影 */
function flyer(g: CanvasRenderingContext2D, x: number, y: number, s: number, t: number, tilt: number, key: number, wind: number) {
  g.save();
  g.translate(x, y);
  g.rotate(tilt);
  g.scale(s, s);
  g.lineCap = "round";
  g.lineJoin = "round";
  /* 围巾：往下落，风从下往上吹，围巾就往上飘 */
  for (let i = 8; i >= 1; i--) {
    const u = i / 8,
      v = (i - 1) / 8;
    const pt = (k: number, i2: number): [number, number] => [
      1 + k * 14 + Math.sin(t * 7 - i2 * 0.8) * k * 3,
      -2 - k * 11 * wind + Math.cos(t * 6 - i2) * k * 2,
    ];
    const [x1, y1] = pt(v, i - 1),
      [x2, y2] = pt(u, i);
    g.strokeStyle = SEA;
    g.lineWidth = 3.4 * (1 - v * 0.6);
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
  }
  /* 腿，悬着轻轻摆 */
  for (const [hx, ph] of [
    [-2.6, 0],
    [2.6, 1.3],
  ] as const) {
    const a = Math.sin(t * 2.4 + ph) * 0.18;
    const fx = hx + Math.sin(a) * 11,
      fy = 11 + Math.cos(a) * 11;
    g.strokeStyle = "#2B3A48";
    g.lineWidth = 3.2;
    g.beginPath();
    g.moveTo(hx, 11);
    g.lineTo(fx, fy);
    g.stroke();
    g.strokeStyle = "#9E4526";
    g.lineWidth = 3.6;
    g.beginPath();
    g.moveTo(fx - 0.5, fy + 0.6);
    g.lineTo(fx + 1.6, fy + 0.8);
    g.stroke();
  }
  /* 衣服：陶土色的短袍，青铜色腰带 */
  g.fillStyle = CLAY;
  g.beginPath();
  g.moveTo(-5.5, -1);
  g.quadraticCurveTo(0, -3, 5.5, -1);
  g.lineTo(7.5, 12);
  g.quadraticCurveTo(0, 14, -7.5, 12);
  g.closePath();
  g.fill();
  g.strokeStyle = BRONZE;
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(-6.4, 5);
  g.lineTo(6.4, 5);
  g.stroke();
  /* 手：张开保持平衡，右手托着钥匙 */
  const sway = Math.sin(t * 2) * 1;
  g.strokeStyle = "#A9502F";
  g.lineWidth = 2.6;
  g.beginPath();
  g.moveTo(-5, 1);
  g.lineTo(-11, 7 - sway);
  g.stroke();
  g.beginPath();
  g.moveTo(5, 1);
  g.lineTo(11, 7 + sway);
  g.stroke();
  g.fillStyle = "#E9C7A2";
  g.beginPath();
  g.arc(-11.4, 7.6 - sway, 1.6, 0, TAU);
  g.arc(11.4, 7.6 + sway, 1.6, 0, TAU);
  g.fill();
  if (key > 0.02) {
    const kg = g.createRadialGradient(12.5, 10 + sway, 0, 12.5, 10 + sway, 9 * key);
    kg.addColorStop(0, `rgba(242,196,90,${0.85 * key})`);
    kg.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = kg;
    g.fillRect(3.5, 1 + sway, 18, 18);
  }
  g.fillStyle = key > 0.5 ? "#F2C45A" : BRONZE_DARK;
  g.beginPath();
  g.arc(12.5, 10 + sway, 1.9, 0, TAU);
  g.fill();
  /* 头 */
  g.fillStyle = "#E9C7A2";
  g.beginPath();
  g.arc(0, -7.5, 5.6, 0, TAU);
  g.fill();
  g.fillStyle = "#2A2622";
  g.beginPath();
  g.arc(0, -8.2, 5.8, Math.PI * 1.02, Math.PI * 1.98);
  g.quadraticCurveTo(3, -10, -5.7, -8.4);
  g.fill();
  g.fillStyle = "rgba(200,100,60,.35)";
  g.beginPath();
  g.arc(2.8, -5.8, 1.2, 0, TAU);
  g.fill();
  /* 竹蜻蜓：竹杆（带一道竹节）、转轴、一片桨 */
  g.fillStyle = "#B89B5E";
  g.fillRect(-0.9, -21, 1.8, 8);
  g.fillStyle = "#8C6A2E";
  g.fillRect(-1.1, -17.4, 2.2, 0.8);
  g.fillStyle = "rgba(201,164,92,.2)";
  g.beginPath();
  g.ellipse(0, -21.5, 15.5, 2.3, 0, 0, TAU);
  g.fill();
  const th = t * 24,
    ex = 15 * Math.cos(th);
  g.strokeStyle = BRONZE;
  g.lineWidth = 1 + 1.9 * Math.abs(Math.sin(th));
  g.beginPath();
  g.moveTo(-ex, -21.5);
  g.lineTo(ex, -21.5);
  g.stroke();
  g.strokeStyle = "rgba(255,255,255,.55)";
  g.lineWidth = 0.6;
  g.beginPath();
  g.moveTo(-ex * 0.9, -22);
  g.lineTo(ex * 0.9, -22);
  g.stroke();
  g.fillStyle = BRONZE_DARK;
  g.beginPath();
  g.arc(0, -21.5, 1.6, 0, TAU);
  g.fill();
  g.restore();
}

/* ---------- 跑起来 ---------- */

/* 直接打开某个应用的地址（/events/…、/archive/…，或者旧的 #/…）：来的人要的是这个应用，不是这座城。
   不放降落，只铺一层这个应用的底色（桌面整屏打开它时也是这个颜色），应用的页面一出来就淡出。
   pol 报了没起来，或者页面画出来了，也让开 */
/* 各应用图标的底色，抄自 V0.2 各应用清单的 c，和 apps/web/src/main.ts 桌面图标的底色是同一份；改了要一起改。
   这个文件不 import 别的模块：它在入口脚本之前跑，入口还没下载完它就要画 */
const COLORS = new Map([
  ["passport", "#1D3B6A"],
  ["embassy", "#4B5A2A"],
  ["events", "#4E1F2B"],
  ["archive", "#E8DCC2"],
  ["garden", "#D8A444"],
  ["kiln", "#C8643C"],
  ["log", "#DCE3E8"],
  ["hall", "#2A3B33"],
  ["identity", "#12263A"],
  ["live", "#23201C"],
  ["tape", "#2B1416"],
  ["clock", "#1E4E5C"],
  /* pol 的地址：/workshop 是工坊，/push 是出品，/settings 是市政厅（设置），/notes 是日志，/me 是身份；旧的 #/… 也认 */
  ["workshop", "#C8643C"],
  ["push", "#C8643C"],
  ["settings", "#2A3B33"],
  ["notes", "#DCE3E8"],
  ["me", "#12263A"],
]);
/* pol 的信号（apps/web/src/main.ts 写在 <html> 上）：启动进度、失败、页面已画出 */
const polProgress = () => Number(document.documentElement.dataset.polBoot);
const polFailed = () => document.documentElement.dataset.polBoot === "failed";
const polReady = () => document.documentElement.dataset.polReady === "1";
const deep = (location.hash.startsWith("#/") ? location.hash.slice(2) : location.pathname.slice(1)).split("/")[0] ?? "";
/* 等了这么久还没动静，就写一句「网络较慢，请稍候」（降落那一页、只铺底色那一页都是） */
const SLOW_AFTER = 7000;
/* 这个底色（#RRGGBB）算不算亮：亮的上面写深色的字 */
const bright = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150;
};

// The way out by the clock. This page is drawn in animation frames and decides in them when to land; a browser may
// give no frame for a long time while its timers still run: a tab in the background, a covered window, an embedded
// browser that paints only when it must. In the Claude app's browser on 2026-11-20 the desktop was drawn at 2.7 s and
// this page left at 39 s, when the first frame came. So whether it leaves is also asked on a timer; the frames still
// draw the landing whenever they come.

/** No frame for this long: the browser has stopped giving them. They come every 16 ms; a busy page skips a few. */
const STALLED_MS = 1000;
/**
 * The longest this page stays once the page under it is drawn. In frames it lands within about 3 s of that (run: at
 * least 1.6 s on the screen, then a landing of at most 1.4 s), so this never cuts a landing that frames are drawing.
 */
const AT_MOST_MS = 4000;

/** What this page knows at one moment, all times as performance.now() gives them. */
export interface ExitState {
  /** When the page under it was first seen drawn (data-pol-ready); undefined while it is not. */
  readonly readyAt: number | undefined;
  /** pol said it did not start (data-pol-boot is "failed"). */
  readonly failed: boolean;
  /** When this page last drew a frame; when it started, before any frame. */
  readonly lastFrameAt: number;
  readonly now: number;
}

/**
 * Whether this page leaves now, without waiting for another frame. Never before the page under it is drawn or pol has
 * failed; after that, once frames have stopped, and in any case AT_MOST_MS after the page is drawn, so that a slow
 * trickle of frames cannot keep it up either.
 */
export function leaveByClock(s: ExitState): boolean {
  const stalled = s.now - s.lastFrameAt > STALLED_MS;
  // A failed start is left to the frames while they come: they clear the way within half a second and start again.
  if (s.failed) return stalled;
  if (s.readyAt === undefined) return false;
  return stalled || s.now - s.readyAt > AT_MOST_MS;
}

/** Asks leaveByClock four times a second until it says yes, then calls `leave` once; the returned function stops asking. */
function watchExit(
  signals: { ready: () => boolean; failed: () => boolean; lastFrameAt: () => number },
  leave: (failed: boolean) => void,
): () => void {
  let readyAt: number | undefined;
  const timer = setInterval(() => {
    const now = performance.now();
    if (readyAt === undefined && signals.ready()) readyAt = now;
    const failed = signals.failed();
    if (!leaveByClock({ readyAt, failed, lastFrameAt: signals.lastFrameAt(), now })) return;
    clearInterval(timer);
    leave(failed);
  }, 250);
  return () => clearInterval(timer);
}

function quiet(el: HTMLElement, color: string, settleMs = 400) {
  el.innerHTML = "";
  el.style.background = color;
  el.setAttribute("aria-label", t("正在打开"));
  let deskAt = 0,
    startAt = 0,
    told = false,
    left = false,
    lastFrameAt = performance.now();
  // Leaving: decided in a frame, or by the clock when frames stopped (watchExit); whichever comes first, once.
  const finish = (failed: boolean) => {
    if (left) return;
    left = true;
    unwatch();
    if (failed) retryOnce();
    else booted();
    el.classList.add("gone");
    mark("landed");
    setTimeout(() => el.remove(), 400);
  };
  const unwatch = watchExit({ ready: polReady, failed: polFailed, lastFrameAt: () => lastFrameAt }, finish);
  const check = (now: number) => {
    if (left) return;
    lastFrameAt = performance.now();
    const failed = polFailed();
    if (!deskAt && polReady()) deskAt = now;
    const done = failed || (deskAt && now - deskAt >= settleMs);
    /* 七秒了还是一片底色：写上和降落那一页一样的一句，不然人分不清是在等还是卡死了。字的深浅照底色挑 */
    startAt ||= now;
    if (!done && !told && now - startAt > SLOW_AFTER) {
      told = true;
      const line = document.createElement("p");
      line.className = "landing-line";
      line.style.color = bright(color) ? "#14202B" : "#E6EDF3";
      line.textContent = t("网络较慢，请稍候");
      el.append(line);
    }
    if (!done) {
      requestAnimationFrame(check);
      return;
    }
    finish(failed);
  };
  requestAnimationFrame(check);
}

const host = document.getElementById("landing");
/* 一个人的网站：纸色，和花园访客页的底一样 */
const PERSON = "#F7F6F2";
const SURFACE = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "#0C1117" : "#F7F6F2");
/* 身份流程页（新建身份、登录、找回、设备配对）属于独立页面，直接静默加载，不播城邦降落动画 */
const IDENTITY_ROUTES = new Set(["new", "receive", "recover", "give", "link", "login"]);
const deepColor = COLORS.get(deep);
const quietBoot = takeQuietBoot();
if (host && deep.startsWith("@")) quiet(host, PERSON);
else if (host && (quietBoot || IDENTITY_ROUTES.has(deep))) quiet(host, SURFACE(), 0);
else if (host && deepColor) quiet(host, deepColor);
else if (host) run(host, false);

/* 换城时再放一次：新搭一层加载页，从高处直接往那座城的广场落下去，落地就淡出。点一下、按个键就跳过 */
(globalThis as { sibianFly?: () => void }).sibianFly = () => {
  if (document.getElementById("landing")) return;
  const el = document.createElement("div");
  el.id = "landing";
  el.setAttribute("role", "status");
  el.setAttribute("aria-label", t("正在切换城"));
  el.innerHTML = '<canvas aria-hidden="true"></canvas><p class="landing-line"></p>';
  document.body.appendChild(el);
  run(el, true);
};

function run(host: HTMLElement, fly: boolean) {
  if (!fly) mark("landing");
  const at = where();
  /* 第一次来还不知道门口：问一声服务器，城名赶在字幕之前写上（城的服务也会问，记下来给下一次） */
  /* 这一问放在 globalThis.__sibianDoor 上，城的服务、大使馆开机时接着用（lib/polis.js 的 doorInfo），不再各问一遍 */
  const canvasEl = host.querySelector("canvas");
  const lineEl = host.querySelector<HTMLElement>(".landing-line");
  if (!canvasEl || !lineEl) return;
  const canvas = canvasEl;
  const g = canvas.getContext("2d");
  const line = lineEl;
  host.setAttribute("aria-label", t("正在打开")); // 页面上写死的是原文，这里换成人选的语言
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const P = palette();
  host.style.setProperty("--landing-line", P.line);
  document.documentElement.dataset.landingNight = String(P.night);

  /* 这座城等第二帧再搭、再画：第一帧什么都不做，浏览器先把 head 里内联样式的天和海画出来（首帧），
     慢手机上不让搭城的这几十毫秒挡着第一眼 */
  let sc!: Scene,
    dpr = 1,
    built = false,
    armed = false;
  const size = () => {
    dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    sc = build(innerWidth, innerHeight, at);
  };
  const onResize = () => {
    if (built) size();
  };
  addEventListener("resize", onResize);

  const start = performance.now();
  let last = start,
    shown = fly ? 1 : 0,
    alt = 1,
    key = fly ? 1 : 0,
    lastState = "",
    failedAt = 0,
    since = start,
    lastP = 0,
    keyAt = 0;
  /* 落地：桌面好了就落，但先让人看清「我下到{城名}」——今天第一次打开，从出现到落地至少 1.6 秒，落地放 1.1–1.4 秒；
     同一天再打开至少 0.9 秒，落地 0.65 秒。点一下或按个键就直接淡出（还在等的时候点，桌面一好就淡出） */
  const minShow = fly ? 0 : FIRST_TODAY ? 1600 : 900;
  let finaleAt = 0,
    finaleAlt = 1,
    finaleLen = 950,
    skipped = false;
  const skip = () => {
    if (finaleAt) finaleAt = Math.min(finaleAt, performance.now() - finaleLen * 0.72);
    else skipped = true;
  };
  addEventListener("pointerdown", skip);
  addEventListener("keydown", skip);
  const lit: number[] = new Array(12).fill(0);
  const streaks = Array.from({ length: 14 }, () => [Math.random(), Math.random(), Math.random()]);
  const sparks: { x: number; y: number; vx: number; vy: number; at: number }[] = [];
  let fx = 0,
    fy = -80;

  const say = (text: string) => {
    if (line.textContent !== text) line.textContent = text;
  };

  /* 画的时候出了错（旧手机上要不到画布、内存不够）：这一页自己让开。它盖着整个页面、收走点击，
     停在那里的话，底下的城邦照常开起来了人也碰不到 */
  function frame(now: number) {
    lastFrameAt = performance.now();
    try {
      draw(now);
    } catch (e) {
      console.error(e);
      stop();
    }
  }
  function draw(now: number) {
    if (!built) {
      if (!armed) {
        armed = true;
        raf = requestAnimationFrame(frame);
        return;
      }
      size();
      built = true;
      fx = sc.cx;
    }
    const dt = Math.min(0.05, (now - last) / 1000),
      tm = still ? 0 : (now - start) / 1000;
    last = now;

    /* 读页面：pol 的启动进度、页面画出来没有、失败。换城时不读，悬停一小会儿就往下落 */
    const progress = fly ? 1 : polProgress();
    const target = Number.isFinite(progress) ? clamp(progress) : shown;
    /* pol 没有压在加载页上面的开户层：没有身份的人在桌面上开户，这一页先落地让开 */
    const welcome = false;
    const ready = fly ? now - start > 700 : polReady();
    const failed = !fly && polFailed();
    const state = ready ? "ready" : failed ? "failed" : welcome ? "welcome" : "arriving";

    if (state === "failed" && !failedAt) {
      failedAt = now;
      host.classList.add("gone");
      retryOnce();
    }
    if (state === "ready" && lastState !== "ready" && !fly) booted();
    if (failedAt && now - failedAt > 500) {
      stop();
      return;
    }
    if (lastState === "welcome" && state !== "welcome") {
      /* 开户页上挑好了身份：钥匙亮起来，迸出一圈火星，停一小会儿让人看清，再往下落 */
      keyAt = now;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        sparks.push({ x: fx, y: fy, vx: Math.cos(a) * 60, vy: Math.sin(a) * 60, at: now });
      }
    }
    if (state !== lastState) since = now;
    lastState = state;
    if (state === "ready" && !finaleAt && (!keyAt || now - keyAt > 450) && (skipped || now - start >= minShow)) {
      /* 刚挑好身份的那一下（钥匙亮起来）留四百五十毫秒；点过一下的直接淡出 */
      finaleAt = now;
      finaleAlt = alt;
      finaleLen = still ? 250 : fly ? 500 + 700 * alt : FIRST_TODAY ? 1100 + 300 * alt : 650;
      if (skipped) finaleAt -= finaleLen * 0.72;
      host.classList.add("landing-finale");
    }

    const p = finaleAt ? 1 : target;
    shown += (p - shown) * (1 - Math.exp(-dt * (still ? 60 : 3.5)));
    if (Math.abs(p - lastP) > 0.001) {
      lastP = p;
      since = now;
      /* 第一次来时还不知道城名：main.ts 问完主机、记下 pol.city 才把进度推到 0.3，进度一动就再读一次，城名赶在落地前写上 */
      if (!fly && !at.name) at.name = polCity()?.name ?? "";
    }
    const litCount = Math.round(shown * 12 - 0.3);
    for (let i = 0; i < 12; i++) if (i < litCount && !lit[i]) lit[i] = now;

    /* 高度：开户时悬着；启动时随进度往下落，落到大约一半；桌面出来，落地 */
    const k = finaleAt ? clamp((now - finaleAt) / finaleLen) : 0;
    const wantAlt = welcome || now - keyAt < 450 ? 1 : 1 - 0.55 * shown;
    if (!finaleAt) alt += (wantAlt - alt) * (1 - Math.exp(-dt * 2.5));
    const flying = finaleAt ? finaleAlt * (1 - ease.inOut(clamp(k / 0.6))) : alt;
    key += ((welcome ? 0.12 : 1) - key) * (1 - Math.exp(-dt * 4));

    const base = Math.max(1.3, Math.min(sc.W, sc.H) / 330);
    const hoverY = sc.horizon * 0.42,
      landY = sc.cy - 21 * base * 0.72;
    const entry = still ? 1 : ease.out(clamp((now - start) / 1100));
    const tx = sc.cx + Math.sin(tm * 0.6) * sc.W * 0.05 * flying;
    const ty = lerp(landY, hoverY, flying) + (still ? 0 : Math.sin(tm * 2.2) * 5 * flying);
    const nfx = lerp(sc.cx, tx, flying),
      nfy = lerp(-90, ty, entry);
    const vx = (nfx - fx) / Math.max(dt, 0.001);
    fx = nfx;
    fy = nfy;
    const fs = base * lerp(0.72, 1.3, flying);

    /* 镜头：进度越多离城越近一点；落地以后推进广场 */
    const zoom = 1 + 0.05 * shown + (finaleAt && !still ? 0.5 * ease.in(clamp((k - 0.55) / 0.45)) : 0);
    if (finaleAt) host.style.opacity = String(1 - ease.inOut(clamp((k - 0.7) / 0.3)));

    if (!g) {
      stop();
      return;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    sky(g, sc, P, tm);
    if (!still) clouds(g, sc, P, dt);
    birds(g, sc, P, tm, still ? 0 : dt);
    g.save();
    g.translate(sc.cx, sc.cy);
    g.scale(zoom, zoom);
    g.translate(-sc.cx, -sc.cy);
    seaAndIsland(g, sc, P, tm);
    traffic(g, sc, P, tm, shown);
    altars(g, sc, P, lit, now);
    /* 人的影子：越低越大、越深 */
    g.fillStyle = P.night ? "rgba(0,0,0,.35)" : "rgba(20,32,43,.2)";
    g.globalAlpha = 0.25 + 0.75 * (1 - flying);
    g.beginPath();
    g.ellipse(lerp(sc.cx, fx, 0.4), sc.cy, (5 + 9 * (1 - flying)) * base, (5 + 9 * (1 - flying)) * base * sc.tilt, 0, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
    /* 落地的三道涟漪 */
    if (finaleAt && k > 0.58) {
      for (let i = 0; i < 3; i++) {
        const q = clamp((k - 0.58 - i * 0.07) / 0.4);
        if (q <= 0) continue;
        g.strokeStyle = SEA;
        g.globalAlpha = (1 - q) * 0.8;
        g.lineWidth = 2.4 * base * (1 - q * 0.5);
        g.beginPath();
        g.ellipse(sc.cx, sc.cy, sc.R * 0.5 * q, sc.R * 0.5 * q * sc.tilt, 0, 0, TAU);
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    for (const b of sc.buildings) building(g, b, P, tm, shown * 1.02);
    g.restore();

    /* 往下落时，身边的风往上走 */
    if (!still && flying > 0.05) {
      const fall = finaleAt ? 2.2 : 0.6 + shown;
      g.strokeStyle = P.night ? "rgba(201,213,226,.35)" : "rgba(20,32,43,.18)";
      g.lineWidth = 1;
      for (const st of streaks as [number, number, number][]) {
        st[1] = (st[1] - dt * 0.5 * fall + 1) % 1;
        const sx = fx + ((st[0] - 0.5) * 120 * fs) / base,
          sy = fy + ((st[1] - 0.5) * 160 * fs) / base;
        g.globalAlpha = 0.6 * flying * Math.sin(st[1] * Math.PI);
        g.beginPath();
        g.moveTo(sx, sy);
        g.lineTo(sx, sy + ((8 + st[2] * 14) * fs) / base);
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    flyer(g, fx, fy, fs, tm, clamp(-vx / 900, -0.25, 0.25) + (still ? 0 : Math.sin(tm * 1.3) * 0.04 * flying), key, 0.6 + 0.4 * flying);
    for (let i = sparks.length - 1; i >= 0; i--) {
      const sp = sparks[i];
      if (!sp) continue;
      const age = (now - sp.at) / 700;
      if (age >= 1) {
        sparks.splice(i, 1);
        continue;
      }
      g.fillStyle = "#F2C45A";
      g.globalAlpha = 1 - age;
      g.beginPath();
      g.arc(
        sp.x + ((sp.vx * age * fs) / base) * 0.6 + 12 * fs,
        sp.y + ((sp.vy * age * fs) / base) * 0.6 + 10 * fs,
        (1.8 * fs) / base,
        0,
        TAU,
      );
      g.fill();
    }
    g.globalAlpha = 1;

    /* 底下一行字 */
    const slow = !welcome && !finaleAt && now - since > SLOW_AFTER;
    /* 开头是《理想国》的第一句：κατέβην χθὲς εἰς Πειραιᾶ，「昨天，我下到比雷埃夫斯港」。第一个词就是「下去」——
       苏格拉底从雅典城下到港口；人从天上下到这座城。有城的人看到的是仿这句的「我下到{城名}」，从降落到落地一直是这一句 */
    const opening = () =>
      at.name
        ? t("我下到{city}", {
            city: at.name,
            $note:
              "仿《理想国》第一句（Κατέβην χθὲς εἰς Πειραιᾶ，「昨天，我下到比雷埃夫斯港」），港口换成这个人所在的城，不带「昨天」；保留「下去」这个动作",
          })
        : t("昨天，我下到比雷埃夫斯港", {
            $note: "《理想国》第一句（Κατέβην χθὲς εἰς Πειραιᾶ）。用这门语言通行的译法，保留「下去」这个动作",
          });
    say(
      state === "welcome"
        ? t("一位新居民，正在到来")
        : fly && !finaleAt
          ? at.name
            ? t("下到{city}去", { city: at.name })
            : t("回到自己的城")
          : finaleAt
            ? opening()
            : slow
              ? t("网络较慢，请稍候")
              : opening(),
    );

    if (finaleAt && k >= 1) {
      stop();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  // Leaving when frames stopped (watchExit): as the frames do, a drawn page clears the retry mark and a failed start is
  // tried once more, unless the frames already did.
  let lastFrameAt = performance.now();
  const unwatch = watchExit(
    {
      ready: fly ? () => performance.now() - start > 700 : polReady,
      failed: fly ? () => false : polFailed,
      lastFrameAt: () => lastFrameAt,
    },
    (failed) => {
      if (failed) {
        if (!failedAt) retryOnce();
      } else if (!fly && lastState !== "ready") booted();
      stop();
    },
  );
  let raf = requestAnimationFrame(frame);
  function stop() {
    unwatch();
    if (!host.isConnected) return;
    cancelAnimationFrame(raf);
    removeEventListener("resize", onResize);
    removeEventListener("pointerdown", skip);
    removeEventListener("keydown", skip);
    delete document.documentElement.dataset.landingNight;
    host.remove();
    if (!fly) mark("landed");
  }
}
