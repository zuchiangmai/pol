/* 播客的界面（React）。没有节目：新建节目的表单。有节目：节目卡（封面、名字、订阅地址、上传状态；城没开订阅时说一句），
   单集列表（还没到发布时刻的在前），编辑节目资料、添加和编辑一集都在原处展开。样子见 podcast.css。
   V0.2's (sibian-os src/apps/podcast/view.jsx), kept as it was. pol's: the app (market/podcast) hands
   over its api, which flows.js wraps into the one this view reads (PodcastPage); the feed's address is
   asked of the api when copied; the cover is shown by its CID through os.file (FileImage, useFile). */
import { useEffect, useMemo, useState } from "react";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { CATEGORIES, clock } from "./lib/podcast.js";
import { domain, fmt, locale } from "../../v02/lib/i18n.js";
import { pageApi } from "./flows.js";
import { FileImage, useFile } from "../../v02/file.tsx";
import { publicUrl } from "../../v02/lib/address.js";
import "./podcast.css";

const t = domain("podcast");

/* Apple 的分类，按看的人的语言写 */
const categoryNames = () => ({
  "Arts": t("艺术", { $ctx: "播客分类" }), "Business": t("商业", { $ctx: "播客分类" }), "Comedy": t("喜剧", { $ctx: "播客分类" }),
  "Education": t("教育", { $ctx: "播客分类" }), "Fiction": t("虚构", { $ctx: "播客分类" }), "Government": t("政府", { $ctx: "播客分类" }),
  "History": t("历史", { $ctx: "播客分类" }), "Health & Fitness": t("健康与健身", { $ctx: "播客分类" }), "Kids & Family": t("儿童与家庭", { $ctx: "播客分类" }),
  "Leisure": t("休闲", { $ctx: "播客分类" }), "Music": t("音乐", { $ctx: "播客分类" }), "News": t("新闻", { $ctx: "播客分类" }),
  "Religion & Spirituality": t("宗教与灵性", { $ctx: "播客分类" }), "Science": t("科学", { $ctx: "播客分类" }), "Society & Culture": t("社会与文化", { $ctx: "播客分类" }),
  "Sports": t("体育", { $ctx: "播客分类" }), "Technology": t("科技", { $ctx: "播客分类" }), "True Crime": t("真实罪案", { $ctx: "播客分类" }), "TV & Film": t("影视", { $ctx: "播客分类" }),
});
const typeNames = () => ({ full: t("正片", { $ctx: "单集类型" }), trailer: t("预告", { $ctx: "单集类型" }), bonus: t("特别篇", { $ctx: "单集类型" }) });
/* 语言的名字按看的人的语言写（Intl），认不得的写语言码 */
const langName = (code) => { try { return new Intl.DisplayNames([locale()], { type: "language" }).of(code) || code; } catch (e) { return code; } };
/* datetime-local 的值（本地时间）和毫秒互换 */
const toLocal = (ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
const fromLocal = (s) => (s ? new Date(s).getTime() : NaN);
/* 选的文件的本地地址：换了就放掉上一个 */
function useObjectUrl(file) {
  const url = useMemo(() => (file ? URL.createObjectURL(file) : ""), [file]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url;
}

/* What the shell draws: the app's api, wrapped for the page (flows.js) */
export function PodcastPage({ os, api }) {
  const page = useMemo(() => pageApi(os, api), [os, api]);
  return <PodcastView os={os} api={page} />;
}

export function PodcastView({ os, api }) {
  const tick = useTick(os, ["site/*", "id/*"], { also: [api.onChange] });
  const s = useMemo(() => api.state(), [tick]);
  const [mode, setMode] = useState("");   // "" | "show"（编辑资料）| "ep"（添加一集）| 某一集的 GUID（编辑它）
  const [busy, setBusy] = useState(false);
  /* 一个动作：做完收起表单；出错留着表单、提示原因 */
  const run = (fn) => async (...a) => {
    if (busy) return;
    setBusy(true);
    try { if ((await fn(...a)) !== false) setMode(""); } catch (x) { os.toast(x.message, true); } finally { setBusy(false); }
  };
  const show = s.body?.show;
  const unpublish = run(async () => {
    if (!(await api.confirm(t("取消发布节目？"), t("节目页和订阅地址将不再可用"), t("取消发布")))) return false;
    return api.unpublishShow();
  });
  return (
    <div className="frame pc-frame">
      <div className="pc">
        <header className="pc-top"><button type="button" className="pc-home" data-home="" aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button><h1>{os.title()}</h1>
          {s.online ? null : <span className="pc-chip warn">{t("离线")}</span>}</header>
        {s.hosted ? null : <p className="pc-note">{s.noHost}</p>}
        {!show ? (s.hosted ? <ShowForm os={os} s={s} api={api} busy={busy} onSave={run(api.saveShow)} /> : null)
          : mode === "show" ? <ShowForm os={os} s={s} api={api} busy={busy} onSave={run(api.saveShow)} onCancel={() => setMode("")} onUnpublish={unpublish} />
          : <ShowCard os={os} s={s} api={api} onEdit={s.hosted ? () => setMode("show") : null} />}
        {show ? <section className="pc-eps">
          <div className="pc-eps-head"><h2>{t("单集")}</h2>{s.hosted && mode !== "ep" ? <button type="button" className="btn primary" onClick={() => setMode("ep")}>{t("添加单集")}</button> : null}</div>
          {mode === "ep" ? <EpForm busy={busy} onSave={run(api.addEpisode)} onCancel={() => setMode("")} /> : null}
          {s.eps.length ? <ul className="plain">{s.eps.map((e) => (mode === e.guid
            ? <li key={e.guid}><EpForm ep={e} busy={busy} onSave={run((f) => api.editEpisode(e.guid, f))} onCancel={() => setMode("")}
              onRemove={run(async () => (await api.confirm(t("移除「{title}」？", { title: e.title }), t("移除后订阅者将不再看到此单集"), t("移除"))) ? api.removeEpisode(e.guid) : false)} /></li>
            : <li key={e.guid} className="pc-ep">
              <span className="pc-ep-t"><b>{e.title}</b><span className="meta">{fmt.dateTime(e.at, { dateStyle: "medium", timeStyle: "short" })}{e.dur ? <> · {clock(e.dur)}</> : null}</span></span>
              {e.at > Date.now() ? <span className="pc-chip">{t("待发布")}</span> : null}
              {s.hosted ? <button type="button" className="link" onClick={() => setMode(e.guid)}>{t("编辑")}</button> : null}
            </li>))}</ul> : mode === "ep" ? null : <p className="pc-empty">{t("暂无单集")}</p>}
        </section> : null}
      </div>
    </div>);
}

/* 节目卡：封面、名字、主播，订阅地址（复制），上传状态，打开节目页。
   pol: the feed's address is the city's feed service's. A city that does not run it has no subscriptions: the card says so
   once, in place of the address, its copy and the page. The service may give a path (a host that does not know its public
   origin): it is written out in full. The show's page is drawn only when the city's host serves one (s.page). */
function ShowCard({ os, s, api, onEdit }) {
  const show = s.body.show;
  const feed = !s.feed ? "" : /^https?:\/\//.test(s.feed) ? s.feed : publicUrl(s.feed);
  const copy = async () => { try { await navigator.clipboard.writeText(feed || api.feedUrl()); os.toast(t("已复制")); } catch (e) { os.toast(t("复制失败"), true); } };
  return (
    <section className="pc-show">
      <FileImage os={os} cid={s.cover || undefined} type={s.coverType || undefined} className="pc-cover" alt="" />
      <div className="pc-show-t">
        <h2>{show.title}</h2>
        <span className="meta">{show.author}</span>
        {s.feeds ? <div className="pc-feed"><span className="meta">{t("订阅地址", { $ctx: "feed 的地址，贴进播客应用就能订阅" })}</span><code>{feed || "…"}</code>
          {feed ? <button type="button" className="link" onClick={copy}>{t("复制")}</button> : null}</div>
          : <p className="pc-feed meta">{t("本城未开启播客订阅", { $ctx: "城没有运行订阅服务（feed）：节目没有订阅地址" })}</p>}
        <div className="pc-row">
          {s.uploading ? <span className="pc-chip">{t("上传中")}</span>
            : s.failed ? <><span className="pc-chip warn">{t("上传失败")}</span><button type="button" className="link" onClick={api.retry}>{t("重试")}</button></>
            : !s.sent ? <span className="pc-chip">{t("待上传")}</span> : null}
          {s.page ? <a className="link" href={s.page} target="_blank" rel="noopener">{t("打开节目页")}</a> : null}
          {onEdit ? <button type="button" className="link" onClick={onEdit}>{t("编辑资料")}</button> : null}
        </div>
      </div>
    </section>);
}

/* 节目资料：新建时只有保存；编辑时多一个取消和取消发布 */
function ShowForm({ os, s, api, busy, onSave, onCancel, onUnpublish }) {
  const b = s.body?.show || s.defaults, names = categoryNames();
  const [f, setF] = useState({ title: b.title || "", about: b.about || "", author: b.author || "", email: b.email || "", lang: b.lang || api.defaultLang(),
    category: b.category || "Society & Culture", explicit: !!b.explicit, cover: null });
  const set = (k) => (ev) => setF({ ...f, [k]: ev.target.type === "checkbox" ? ev.target.checked : ev.target.value });
  const picked = useObjectUrl(f.cover), kept = useFile(os, s.cover || undefined, s.coverType || undefined), cover = picked || kept;
  return (
    <form className="pc-form" onSubmit={(ev) => { ev.preventDefault(); onSave(f); }}>
      <label className="pc-cover-pick">
        {cover ? <img className="pc-cover" src={cover} alt="" /> : <span className="pc-cover empty" />}
        <span className="pc-cover-t"><span className="link">{cover ? t("更换封面") : t("选择封面")}</span><span className="meta">{t("正方形 JPEG 或 PNG，1400 至 3000 像素")}</span></span>
        <input type="file" accept="image/jpeg,image/png" hidden onChange={(ev) => setF({ ...f, cover: ev.target.files[0] || null })} />
      </label>
      <label className="pc-field"><span>{t("名称")}</span><input className="field" value={f.title} maxLength={200} onChange={set("title")} /></label>
      <label className="pc-field"><span>{t("简介")}</span><textarea className="field" rows={4} value={f.about} maxLength={4000} onChange={set("about")} /></label>
      <label className="pc-field"><span>{t("主播")}</span><input className="field" value={f.author} maxLength={200} onChange={set("author")} /></label>
      <div className="pc-two">
        <label className="pc-field"><span>{t("语言")}</span><select className="field" value={f.lang} onChange={set("lang")}>{api.LANGS.map((c) => <option key={c} value={c}>{langName(c)}</option>)}</select></label>
        <label className="pc-field"><span>{t("分类")}</span><select className="field" value={f.category} onChange={set("category")}>{CATEGORIES.map((c) => <option key={c} value={c}>{names[c]}</option>)}</select></label>
      </div>
      <label className="pc-check"><input type="checkbox" checked={f.explicit} onChange={set("explicit")} /><span>{t("含成人内容")}</span></label>
      <label className="pc-field"><span>{t("联系邮箱")}</span><input className="field" type="email" value={f.email} placeholder={t("选填")} maxLength={254} onChange={set("email")} />
        <span className="meta">{t("邮箱将公开在订阅地址中，供各平台认领节目")}</span></label>
      <div className="pc-actions">
        <button type="submit" className="btn primary" disabled={busy}>{s.body ? t("保存") : t("新建节目")}</button>
        {onCancel ? <button type="button" className="link" onClick={onCancel}>{t("取消")}</button> : null}
        {onUnpublish ? <button type="button" className="link danger pc-end" onClick={onUnpublish}>{t("取消发布")}</button> : null}
      </div>
    </form>);
}

/* 一集：新加时要选音频；编辑时不选就保留原来的 */
function EpForm({ ep, busy, onSave, onCancel, onRemove }) {
  const names = typeNames();
  const [f, setF] = useState({ title: ep?.title || "", notes: ep?.notes || "", at: toLocal(ep?.at ?? Date.now()), n: ep?.n ?? "", season: ep?.season ?? "", type: ep?.type || "full", file: null });
  const set = (k) => (ev) => setF({ ...f, [k]: ev.target.value });
  const submit = (ev) => { ev.preventDefault(); onSave({ ...f, at: fromLocal(f.at) }); };
  return (
    <form className="pc-form pc-ep-form" onSubmit={submit}>
      <label className="pc-field"><span>{t("音频")}</span>
        <input type="file" accept=".mp3,.m4a,audio/mpeg,audio/mp4" onChange={(ev) => setF({ ...f, file: ev.target.files[0] || null })} />
        <span className="meta">{ep ? t("不选择则保留原音频") : t("MP3 或 M4A")}</span></label>
      <label className="pc-field"><span>{t("标题")}</span><input className="field" value={f.title} maxLength={200} onChange={set("title")} /></label>
      <label className="pc-field"><span>{t("说明")}</span><textarea className="field" rows={4} value={f.notes} maxLength={4000} onChange={set("notes")} /></label>
      <div className="pc-two">
        <label className="pc-field"><span>{t("发布时间")}</span><input className="field" type="datetime-local" value={f.at} onChange={set("at")} /></label>
        <label className="pc-field"><span>{t("类型")}</span><select className="field" value={f.type} onChange={set("type")}>{Object.entries(names).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <div className="pc-two">
        <label className="pc-field"><span>{t("集数")}</span><input className="field" type="number" min="0" step="1" value={f.n} placeholder={t("选填")} onChange={set("n")} /></label>
        <label className="pc-field"><span>{t("季数")}</span><input className="field" type="number" min="1" step="1" value={f.season} placeholder={t("选填")} onChange={set("season")} /></label>
      </div>
      <div className="pc-actions">
        <button type="submit" className="btn primary" disabled={busy}>{ep ? t("保存") : t("发布")}</button>
        <button type="button" className="link" onClick={onCancel}>{t("取消")}</button>
        {onRemove ? <button type="button" className="link danger pc-end" onClick={onRemove}>{t("移除")}</button> : null}
      </div>
    </form>);
}
