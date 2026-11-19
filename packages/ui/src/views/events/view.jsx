/* 活动的界面（React）。index.js 管记录和动作（签名、发到中继、弹出的纸），这里只是外壳：顶栏、按地址挑哪一页。
   只有首页（/events）是日历那一栏；别的地址（新建、编辑、管理、签到、门票、公开页）都占满整个宽度，顶栏左边一个返回键回首页。
   记录变了、换了城、到了下一分钟，只重画变了的那几块；日历滚到哪儿、正在改的标题都留着。布局见 events.css。
   地址（sub）和页面，一页一个文件（活动一期的分工见各文件开头）：
     events                         首页            home.tsx
     events/peek/<一场>              首页，右边抽屉开着这一场（宽屏上点卡）  drawer.tsx
     events/<一场>…                  按地址挑一页    page.tsx
     events/new                     新建活动        new.tsx（表和编辑页共用 form.tsx）
     events/<一场>                   公开页          public.tsx
     events/<一场>/edit              编辑活动        edit.tsx（只给主办）
     events/<一场>/manage[/<标签>[/<筛选>]]  管理页    manage/index.tsx 和 manage/ 下每个标签一个文件（只给主办）；名单的筛选写在最后一段
   各页共用的零件在 parts.tsx，类型在 types.ts */
import { useEffect, useLayoutEffect, useRef } from "react";
import { cityMark } from "../../v02/lib/ui.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useFacts, Raw } from "../../v02/lib/live.jsx";
import { domain } from "../../v02/lib/i18n.js";
import { Home } from "./home.tsx";
import { PEEK } from "./drawer.tsx";
import { EventPage } from "./page.tsx";

const t = domain("events");

const SCAN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/></svg>';
const SHARE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4"/><path d="M6 12H5.5A1.5 1.5 0 0 0 4 13.5v5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-5a1.5 1.5 0 0 0-1.5-1.5H18"/></svg>';
const PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
/* pol: an event's id is its ref, <host DID>~<key> (V0.2: a 64-hex fingerprint) */
const ID = /^[^/~\s]+~[^/\s]+$/;
/* pol: V0.2's id of an event, as old links carry it (/events/<64 hex>) */
const OLD_ID = /^[0-9a-f]{64}$/;

/* 从策展点进来的（?from=curate/<城>/<区>/<一场>）：能审这一场那座城的人，返回键、Esc 回到策展里那一场；
   别人（策展人复制地址栏发出去的）、这一场还没到、别的 from，回活动首页 */
export const backOf = (api, e, from) => (/^curate\/[\w/-]+$/.test(from) && e && api.curates(api.cityOf(e)) ? from : "events");

export function EventsView({ os, sub, api, renderSlot }) {
  /* 活动（api.world 按 ev/* 和城记着）：这几类变了、城变了、中继连上断开、每分钟，重算、重画 */
  const w = useFacts(os, () => api.world(), { reads: ["ev/*", "id/*", "name/*", "arc/block"], every: 60000, also: [api.onChange] });
  const [id, sid] = (sub || "").split("/");
  /* pol: an old link to an event leads to that event as it is now. V0.2's id: kept by the city, signed again by its host, or
     taken in again by the city itself. The ref it had while the city kept it: the record that took its place since.
     The rest of the address (…/manage) comes along. Not found (deleted, never public): the calendar, as for any unknown address. */
  const old = (OLD_ID.test(id || "") || ID.test(id || "")) && !w.has(id);
  const moved = old ? [...w.values()].find((e) => e.was === id || e.also?.includes(id)) : null;
  useLayoutEffect(() => { if (moved) os.go("events/" + moved.id + (sub || "").slice(id.length)); }, [moved?.id]);
  const looking = ID.test(id || "") ? id : "";
  /* 首页右边抽屉里开着的那一场（events/peek/<一场>）：列表还在，不算开着一页 */
  const peek = id === PEEK && ID.test(sid || "") ? sid : "";
  /* 开着一页：看着一场，或者在新建。日历那一栏还挂着（藏起来），回来时滚到哪儿还在哪儿 */
  const one = looking || id === "new";
  const c = api.here();
  const back = backOf(api, w.get(looking), new URLSearchParams(location.search).get("from") || "");

  /* 看哪一场（整页或抽屉里），中继就订哪一场，也算看过它的审核结果、报名结果 */
  useLayoutEffect(() => { api.look(looking || peek); return () => api.look(""); }, [looking, peek]);
  /* 看着一场时按 Esc：先回日历（从策展点进来的回策展），再按一下才回桌面（正在打字、弹出的纸开着时不管，由它们自己处理） */
  useEffect(() => {
    if (!looking) return;
    const onKey = (k) => {
      if (k.key !== "Escape" || k.defaultPrevented || document.querySelector(".sheet-wrap, .k-wrap")) return;
      if (k.target.closest?.("input, textarea, select, [contenteditable]")) return;
      k.preventDefault();
      os.go(back);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [looking, back]);
  /* 整屏一起滚：点进一场从顶上看起，回来时日历还在原来的地方。名单换筛选（地址最后一段）不算换页，不滚回顶上 */
  const frame = useRef(null), kept = useRef(0);
  const at = (sub || "").split("/").slice(0, 3).join("/");
  useLayoutEffect(() => {
    const f = frame.current;
    if (one) f.scrollTop = 0;
    else f.scrollTop = kept.current;
    const on = () => { if (!one) kept.current = f.scrollTop; };
    f.addEventListener("scroll", on, { passive: true });
    return () => f.removeEventListener("scroll", on);
  }, [at]);

  const run = (fn) => async () => { try { await fn(); } catch (x) { os.toast(x.message, true); } };
  const newLabel = t("新建活动"), appName = os.title();
  return (
    <div className="frame" ref={frame}>
      <div className="ev ev-app" data-at={one ? "one" : ""} data-peek={peek ? "" : undefined}>
        <header className="ev-appbar">
          {one ? <a className="home ghost ev-back" href={"/" + back} aria-label={back === "events" ? t("返回活动") : t("返回策展")}><Raw html={CHEVRON} /></a> : null}
          <button type="button" className={"home" + (one ? " ev-home" : "")} data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
          <h1 data-long={[...appName].length > 5 ? "" : undefined}>{appName}</h1>
          {c ? <span className="ev-city"><Raw html={cityMark(c, 18)} /><span>{c.name}</span></span> : null}
          {api.online() ? null : <span className="ev-city off">{t("离线")}</span>}
          <span className="grow" />
          {looking && w.get(looking) ? <button type="button" className="ev-ico" aria-label={t("邀请")} title={t("邀请")} onClick={run(() => api.invite(w.get(looking)))}><Raw html={SHARE} /></button> : null}
          <button type="button" className="ev-ico" aria-label={t("扫码")} onClick={run(api.scan)}><Raw html={SCAN} /></button>
          {/* pol: not on the new page itself, whose 发布 / 提交审核 is the one primary button there */}
          {id === "new" ? null : <button type="button" className="ev-new" data-long={[...newLabel].length > 5 ? "" : undefined} aria-label={newLabel} onClick={() => os.go("events/new")}><Raw html={PLUS} /><span>{newLabel}</span></button>}
        </header>
        <div className="ev-cols">
          <section className="ev-listcol"><Home {...{ os, api, w, looking: looking || peek, peek, run, renderSlot }} /></section>
          <section className="ev-onecol">{one ? <EventPage {...{ os, api, w, sub, run, renderSlot }} /> : null}</section>
        </div>
      </div>
    </div>
  );
}
