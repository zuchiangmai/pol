/* 策展 Social Layer 一区「收入」页上订阅的组那一行（设计见 SOCIAL-LAYER.md「自动收入」）：组名、接下来几场或自动收入到哪了、
   自动收入的开关、一个状态小标记（几点已同步、无法连接、已停止、在别的服务器上运行），和设置、取消订阅。
   开关、设置打开 auto.js 的两张纸；能审的人才点得了 */
import { wall, clock, localTz } from "./lib/ev.js";
import { domain } from "../../v02/lib/i18n.js";
import { sinceLabel } from "./auto.js";

const t = domain("sola");
const at = (ms) => clock(wall(ms, localTz()));

/* 这一行该画成什么样（这个组最新的那一条授权 polis/sola，见 lib/solaauto.js）：off 没开；stopped 开启的人卸任了；
   away 钥匙不在这台服务器上；在这台收着的：ok 已同步、bad 无法连接、wait 还没收过一轮。by 是开启的人，since 是起始日期 */
export function autoState(api, c, f) {
  const g = api.autos(c.id).get(f.group.id);
  if (!g?.auto) return { key: "off" };
  const who = { by: g.by, since: g.auto.since };
  if (!api.reviews(c.id, g.by)) return { key: "stopped", ...who };
  const st = api.status(c.id)?.auto;
  if (!st || st.key !== g.auto.key) return { key: "away", host: g.host, ...who };
  if (st.ok === false) return { key: "bad", next: st.next || 0, ...who };
  return st.at ? { key: "ok", at: st.at, ...who } : { key: "wait", ...who };
}

/* got：这个组接下来的几场（取不到是 null，还在取是 undefined；数组或 { events, more } 都认）；n：这个组收进本城日历的几场 */
export function FollowRow({ api, c, f, got, n, busy, run }) {
  const s = autoState(api, c, f), can = api.reviews(c.id), on = s.key !== "off" && s.key !== "stopped";
  const list = Array.isArray(got) ? got : got?.events;
  const ours = f.group.id === api.bind(c.id)?.group.id ? " · " + t("本城的组") : "";
  const line = s.key === "off" ? (got === null ? t("无法连接") : t("即将举行 {n} 场", { n: list?.length || 0 })) + ours
    : s.key === "stopped" ? t("{name} 已卸任", { name: api.name(s.by) }) + " · " + t("已收入 {n} 场", { n })
    : t("自 {date} 起", { date: sinceLabel(s.since) }) + " · " + t("已收入 {n} 场", { n });
  const tag = s.key === "ok" ? <i className="cu-tag ok">{t("{time} 已同步", { time: at(s.at) })}</i>
    : s.key === "bad" ? <><i className="cu-tag warn">{t("无法连接 Social Layer")}</i>{s.next ? <span className="cu-quiet sl-small">{t("{time} 重试", { time: at(s.next) })}</span> : null}</>
    : s.key === "wait" ? <i className="cu-tag soft">{t("排队中")}</i>
    : s.key === "away" ? <i className="cu-tag">{s.host ? t("在 {host} 上运行", { host: s.host }) : t("在其他服务器上运行")}</i>
    : s.key === "stopped" ? <i className="cu-tag bad">{t("已停止", { $ctx: "小标记：开启自动收入的人卸任了，自动收入停了" })}</i> : null;
  return (
    <li className="sl-follow">
      <div className="sl-frow">
        <span className="grow"><b>{f.group.nickname}</b><span className="m">{line}</span></span>
        <button type="button" role="switch" aria-checked={on} aria-label={t("自动收入")} className={"sl-switch" + (on ? " on" : "")} disabled={busy || !can}
          onClick={() => (on ? api.stopSheet(c, f, n) : api.autoSheet(c, f))}><i /></button>
      </div>
      <div className="sl-frow">
        {tag}<span className="grow" />
        {s.key === "stopped" && can ? <button type="button" className="cu-b sm primary" disabled={busy} onClick={() => api.autoSheet(c, f)}>{t("重新开启")}</button> : null}
        {on && can ? <button type="button" className="cu-b sm ghost" disabled={busy} onClick={() => api.autoSheet(c, f)}>{t("设置", { $ctx: "按钮：改自动收入的起始日期、范围" })}</button> : null}
        {!on && can ? <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => api.unfollow(c, f))}>{t("取消订阅")}</button> : null}
      </div>
    </li>);
}
