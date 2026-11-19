/* 播客 on the page's side: what V0.2's index.js did with the DOM, kept here.
   The app (market/podcast) keeps the records and hands over `api`; this wraps it into
   the api V0.2's view.jsx was written against: the confirm sheet (os.sheet), the
   default language (the person's locale), the line on who may publish, and reading
   a chosen cover or audio file in the browser (size, pixels, length, SHA-256, metadata
   stripped) before handing it to the app to keep. The app keeps it on this device at
   once (ctx.files) and gives back its entry with its CID; the city's host gets it with
   the record that refers to it. */
import { esc } from "../../v02/lib/ui.js";
import { strip } from "../../v02/lib/strip.js";
import { domain, locale } from "../../v02/lib/i18n.js";
import * as P from "./lib/podcast.js";

const t = domain("podcast");
const MB = 1048576;

/* V0.2's defaultLang: the person's language as Apple writes it */
export function defaultLang(langs) {
  const l = locale();
  return l.startsWith("zh-Hant") ? "zh-TW" : l.startsWith("zh") ? "zh-CN" : langs.includes(l.split("-")[0]) ? l.split("-")[0] : "en";
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256Hex = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));

/* The app's words are V0.2's source strings: said in the person's language */
const said = (e) => new Error(t(e instanceof Error ? e.message : String(e)));
const told = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw said(e); } };

/* 确认：标题是动宾加问号，按钮重复那个动词；warn 是一行后果 */
export const confirmOn = (os) => (title, warn, yes) => new Promise((done) => {
  let ok = false;
  os.sheet(`<h2>${esc(title)}</h2>${warn ? `<p class="meta">${esc(warn)}</p>` : ""}
      <div class="links" style="margin-top:16px"><button class="btn primary" data-yes>${esc(yes)}</button><button class="link" data-close>${t("取消")}</button></div>`,
    (box, close) => { box.querySelector("[data-yes]").onclick = () => { ok = true; close(); }; return () => done(ok); });
});

/* 封面：只收 JPEG、PNG，正方形 1400 至 3000 像素，去掉元数据再交给应用存 */
async function coverFile(api, file) {
  const type = file.type === "image/png" || file.type === "image/jpeg" ? file.type : "";
  if (!type) throw new Error(t("封面仅支持 JPEG 或 PNG"));
  let w = 0, h = 0;
  try { const bmp = await createImageBitmap(file); w = bmp.width; h = bmp.height; bmp.close(); } catch (e) { throw new Error(t("无法读取图片")); }
  if (!P.coverOk(w, h)) throw new Error(t("封面须为正方形，边长 1400 至 3000 像素"));
  const bytes = strip(new Uint8Array(await file.arrayBuffer()), type);
  if (!bytes) throw new Error(t("无法读取图片"));
  const hash = await sha256Hex(bytes);
  const entry = await api.keepFile({ hash, mime: type, size: bytes.length, bytes });
  return { path: "/cover." + P.IMAGES[type], entry };
}

function durationOf(file) {
  return new Promise((ok, no) => {
    const a = new Audio(), url = URL.createObjectURL(file);
    const end = (v) => { URL.revokeObjectURL(url); a.removeAttribute("src"); if (v instanceof Error) no(v); else ok(v); };
    a.preload = "metadata";
    a.onloadedmetadata = () => (Number.isFinite(a.duration) && a.duration > 0 ? end(Math.max(1, Math.round(a.duration))) : end(new Error(t("无法读取音频时长"))));
    a.onerror = () => end(new Error(t("无法读取此音频文件")));
    a.src = url;
  });
}

/* 音频：只收 MP3、M4A，单个最多 AUDIO_MAX，读出时长再交给应用存 */
async function audioFile(api, file, guid) {
  const type = P.audioType(file.name);
  if (!type) throw new Error(t("音频仅支持 MP3 或 M4A"));
  if (file.size > P.AUDIO_MAX) throw new Error(t("音频过大，单个最多 {mb} MB", { mb: Math.floor(P.AUDIO_MAX / MB) }));
  const dur = await durationOf(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = await sha256Hex(bytes);
  const entry = await api.keepFile({ hash, mime: type, size: file.size, bytes });
  return { path: "/e/" + guid + "." + P.AUDIO[type], entry, dur };
}

/* The api V0.2's view reads, made from the app's */
export function pageApi(os, api) {
  const lang = () => defaultLang(api.LANGS);
  return {
    confirm: confirmOn(os),
    get me() { return api.me; },
    defaultLang: lang,
    LANGS: api.LANGS,
    onChange: (fn) => api.onChange(fn),
    state() {
      const s = api.state();
      const named = os.me().name;
      const noHost = s.city ? t("仅{city}居民可发布节目", { city: s.city }) : t("仅此服务器所属城的居民可发布节目");
      return {
        ...s,
        noHost: s.hosted ? "" : noHost,
        defaults: { ...s.defaults, author: s.defaults.author || (named.startsWith("…") ? "" : named), lang: lang() },
      };
    },
    feedUrl: () => api.feedUrl(),
    saveShow: told(async (form) => {
      const cover = form.cover ? await coverFile(api, form.cover) : null;
      return api.saveShow({ ...form, lang: P.isLang(form.lang) ? form.lang : lang(), cover });
    }),
    addEpisode: told(async (form) => {
      /* The audio's path takes a fresh id, as V0.2's did (its episode guid) */
      const file = form.file ? await audioFile(api, form.file, P.episodeGuid()) : null;
      return api.addEpisode({ ...form, file });
    }),
    editEpisode: told(async (guid, form) => {
      const file = form.file ? await audioFile(api, form.file, guid) : null;
      return api.editEpisode(guid, { ...form, file });
    }),
    removeEpisode: told((guid) => api.removeEpisode(guid)),
    unpublishShow: told(() => api.unpublishShow()),
    retry: () => api.retry(),
  };
}
