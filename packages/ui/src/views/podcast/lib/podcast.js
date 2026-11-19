/* 播客：节目是园地里的一个地块，site/tree 的种法 kind: "podcast"。
   一版是 { plot, kind: "podcast", files, show, episodes }：
   - show：{ title, about, lang, category, explicit, author, email?, cover（files 里一张图的路径）, guid（podcast:guid）, txt? }；
   - episodes：[{ guid, title, notes, file（files 里一个音频的路径）, dur（秒）, at（发布时刻，毫秒）, n?, season?, type? }]。
   封面、音频按指纹存在 /sites/<身份号前 16 位>/<指纹>，由这一版认领、算个人额度（和园地一样）。
   单集的 GUID 建这一集时生成一次，以后不改；节目的 podcast:guid 建节目时按 Podcasting 2.0 的规矩算一次。
   feed 由服务器按请求现算（server/podcast.py 的 feed_xml），发布时刻在将来的单集不出。
   这里都是纯函数，和 server/podcast.py 同一套规矩（test/podcast.test.mjs 测）。 */
// @ts-check

export const KIND = "podcast";
/* 新开的节目默认放在这个地块上：/@<短名>/podcast/ */
export const PLOT = "podcast";
/* Apple 的 RSS 只认 MP3、AAC；封面只收 JPEG、PNG。值是 enclosure 地址的后缀 */
export const AUDIO = { "audio/mpeg": "mp3", "audio/mp4": "m4a" };
export const IMAGES = { "image/jpeg": "jpg", "image/png": "png" };
/* 一集音频最多这么大（服务器可以配得更小，见 /hub/_host 的 audioMax）；别的文件照园地的上限 */
export const AUDIO_MAX = 400 * 1024 * 1024;
export const EPISODES_MAX = 500;
/* 整版是一条记录，中继一次最多收 1 MB（连同名片）：签之前量一下，超了就不签（说明写满的话，几十集就到了） */
export const RECORD_MAX = 900000;
export const TITLE_MAX = 200, ABOUT_MAX = 4000, NOTES_MAX = 4000, NAME_MAX = 200, TXT_MAX = 4000;
/* 封面的边长：正方形，1400 到 3000 像素（https://podcasters.apple.com/support/5514-show-cover-template） */
export const COVER_MIN = 1400, COVER_MAX = 3000;
/* Apple 的分类（https://podcasters.apple.com/support/1691-apple-podcasts-categories），只用第一级。显示的名字由应用按语言给 */
export const CATEGORIES = ["Arts", "Business", "Comedy", "Education", "Fiction", "Government", "History", "Health & Fitness", "Kids & Family", "Leisure",
  "Music", "News", "Religion & Spirituality", "Science", "Society & Culture", "Sports", "Technology", "True Crime", "TV & Film"];
export const TYPES = ["full", "trailer", "bonus"];

const LANG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[A-Za-z]{2,24}$/;
const GUID = /^[A-Za-z0-9._:-]{1,100}$/;
const PURPOSE = /^[A-Za-z0-9._-]{1,64}$/;
/** @param {object} o @param {string} k */
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** @param {any} v @param {number} most @param {boolean} [need] */
const textOk = (v, most, need = false) => typeof v === "string" && v.length <= most && (!!v.trim() || !need);
/** @param {any} v @param {number} least @param {number} most */
const smallInt = (v, least, most) => Number.isInteger(v) && v >= least && v <= most;

/* 这种文件在节目里最多多大：音频另有上限，别的回 0（照园地的） */
/** @param {string} mime */
export const audioMax = (mime) => (has(AUDIO, mime) ? AUDIO_MAX : 0);
export const isEmail = (/** @type {any} */ v) => typeof v === "string" && EMAIL.test(v);
export const isLang = (/** @type {any} */ v) => typeof v === "string" && LANG.test(v);

/* 一版节目的样子对不对（文件清单本身的写法由 site.js 的 treeOk 先查过）：文件只许音频和封面两种；
   节目资料齐、封面指着一张图；每一集指着一个音频文件，GUID 不重复。和 server/podcast.py 的 pod_ok 一样 */
/** @param {any} b */
export function podOk(b) {
  const files = b?.files && typeof b.files === "object" ? b.files : {};
  if (Object.values(files).some((f) => !has(AUDIO, f?.mime) && !has(IMAGES, f?.mime))) return false;
  const s = b?.show;
  if (!s || typeof s !== "object") return false;
  if (!textOk(s.title, TITLE_MAX, true) || !textOk(s.about, ABOUT_MAX, true) || !textOk(s.author, NAME_MAX, true)) return false;
  if (!isLang(s.lang) || !CATEGORIES.includes(s.category) || typeof s.explicit !== "boolean") return false;
  if (has(s, "email") && !isEmail(s.email)) return false;
  if (typeof s.guid !== "string" || !GUID.test(s.guid)) return false;
  const cover = typeof s.cover === "string" ? files[s.cover] : null;
  if (!cover || !has(IMAGES, cover.mime)) return false;
  const txt = has(s, "txt") ? s.txt : [];
  if (!Array.isArray(txt) || txt.length > 8 || !txt.every((x) => x && typeof x.purpose === "string" && PURPOSE.test(x.purpose) && textOk(x.value, TXT_MAX, true))) return false;
  const eps = b.episodes;
  if (!Array.isArray(eps) || eps.length > EPISODES_MAX) return false;
  const seen = new Set();
  for (const e of eps) {
    if (!e || typeof e !== "object" || typeof e.guid !== "string" || !GUID.test(e.guid) || seen.has(e.guid)) return false;
    seen.add(e.guid);
    const f = typeof e.file === "string" ? files[e.file] : null;
    if (!f || !has(AUDIO, f.mime)) return false;
    if (!textOk(e.title, TITLE_MAX, true) || !textOk(e.notes ?? "", NOTES_MAX) || !smallInt(e.dur, 1, 48 * 3600) || !smallInt(e.at, 1, 1e14)) return false;
    if ((has(e, "n") && !smallInt(e.n, 0, 99999)) || (has(e, "season") && !smallInt(e.season, 1, 9999)) || !TYPES.includes(e.type ?? "full")) return false;
  }
  return true;
}

/* 这一版装得进一条记录吗 */
/** @param {any} body */
export const fits = (body) => new TextEncoder().encode(JSON.stringify(body)).length <= RECORD_MAX;

/* 现在该出的那几集：发布时刻已到，新的在前（和 feed 一样） */
/** @param {any} body @param {number} now */
export const outNow = (body, now) => (body?.episodes || []).filter((/** @type {any} */ e) => e.at <= now)
  .sort((/** @type {any} */ a, /** @type {any} */ b) => b.at - a.at || (a.guid < b.guid ? 1 : -1));
/* 还没到发布时刻的几集，早的在前 */
/** @param {any} body @param {number} now */
export const upcoming = (body, now) => (body?.episodes || []).filter((/** @type {any} */ e) => e.at > now).sort((/** @type {any} */ a, /** @type {any} */ b) => a.at - b.at);

/* 节目的地址（/@<短名>/<地块>/）和 feed 的地址 */
/** @param {string} origin @param {string} base */
export const feedUrl = (origin, base) => origin + base + "/feed.xml";
/* 一个文件按指纹的地址，带后缀（和 feed 里的 enclosure 一样） */
/** @param {string} owner @param {{ hash: string, mime: string }} f */
export const fileUrl = (owner, f) => "/sites/" + owner.slice(0, 16) + "/" + f.hash + "." + (/** @type {Record<string, string>} */ ({ ...AUDIO, ...IMAGES }))[f.mime];

/* 新的一集的 GUID：只在建这一集时生成一次 */
export const episodeGuid = () => crypto.randomUUID();

/* 节目的 podcast:guid：UUIDv5，命名空间 ead4c236-bf58-58c6-a2c6-a6b28d128cb6，名字是去掉协议头和末尾斜杠的 feed 地址
   （https://github.com/Podcastindex-org/podcast-namespace/blob/main/docs/tags/guid.md）。建节目时算一次存进 show.guid */
const GUID_NS = "ead4c236bf5858c6a2c6a6b28d128cb6";
/** @param {string} url */
export async function showGuid(url) {
  const name = String(url).replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "").replace(/\/+$/, "");
  const ns = Uint8Array.from(GUID_NS.match(/../g) || [], (h) => parseInt(h, 16));
  const h = new Uint8Array(await crypto.subtle.digest("SHA-1", new Uint8Array([...ns, ...new TextEncoder().encode(name)]))).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/* 选的音频文件认作哪一种：按后缀（浏览器给的类型各家不一样：audio/x-m4a、audio/mp3……），认不得的是 "" */
/** @param {string} name */
export function audioType(name) {
  const ext = String(name).toLowerCase().split(".").pop();
  return ext === "mp3" ? "audio/mpeg" : ext === "m4a" || ext === "mp4" || ext === "aac" ? "audio/mp4" : "";
}
/* 封面的图合不合 Apple 的规矩：正方形，1400 到 3000 像素 */
/** @param {number} w @param {number} h */
export const coverOk = (w, h) => w === h && w >= COVER_MIN && w <= COVER_MAX;

/* 时长写成 12:31 或 1:12:08（秒） */
/** @param {number} sec */
export function clock(sec) {
  const s = Math.max(0, Math.round(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}
