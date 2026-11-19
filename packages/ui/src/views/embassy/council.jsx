/* 议事：立城之本的事（设计见 EMBASSY.md「议事」）。整块换成深色，和办事分开。
   议案（协调者的任免、下架应用：要提议那一刻一半的协调者同意，写着理由、谁同意了、谁还没表态、异议）、
   协调者（现任；提名、卸任都从这里起，先看清此人再签）、城的根基（地址与公开、服务器、API 密钥、友城）、
   城规（这座城现在照着哪些规矩运转，lib/charter.js 按真在用的数写出来）。 */
import { useEffect, useMemo, useRef } from "react";
import { sigil, cityMark } from "../../v02/lib/ui.js";
import { motionsOf, objectionsOf, stewardsOf, need, oneVote, mayVeto } from "./lib/polis.js";
import { charterOf } from "./lib/charter.js";
import { keyMark } from "../../v02/lib/city-off.js";
import { said } from "../../v02/lib/said.js";
import { Raw } from "../../v02/lib/live.jsx";
import { fmt } from "../../v02/lib/i18n.js";
import { personOf } from "./model.js";
import { t, when, hostOf, acct, daysLeft, Ico, Face, Head, Card, viaLine, roles, motionTitle, logText } from "./parts.jsx";
import { undecided } from "./work.jsx";
import { publicOrigin, shownHost } from "../../v02/lib/address.js";

/* 一个人的几样事实，提名、同意任命前看：入城几天、怎么进来的、现任、经其入城几位 */
export function Facts({ os, c, who }) {
  const p = personOf(c, who);
  if (!p) return null;
  return (
    <dl className="em-facts">
      <dt>{t("入城", { $ctx: "事实的一项：什么时候入城、到现在几天" })}</dt><dd>{p.via.kind === "found" ? t("建城", { $ctx: "谱系：这个人建了这座城" }) : t("{date} · {n} 天", { date: when(p.at), n: p.days })}</dd>
      {p.via.kind === "found" ? null : <><dt>{t("入城方式")}</dt><dd>{viaLine(os, p)}</dd></>}
      <dt>{t("现任", { $ctx: "事实的一项：这个人现在担任的角色" })}</dt><dd>{roles(p).length ? fmt.list(roles(p)) : t("无", { $ctx: "事实的一项：没有担任任何角色" })}</dd>
      <dt>{t("经其入城")}</dt><dd>{t("{n} 位", { n: p.brought })}</dd>
    </dl>
  );
}

/* ---------- 议案 ---------- */
export function Motions({ os, api, c, base }) {
  const now = Date.now(), me = api.me;
  const motions = motionsOf(c, now), objections = useMemo(() => objectionsOf(c), [c]);
  const n = stewardsOf(c).length;
  const past = useMemo(() => api.log(c).filter((e) => e.kind === "coord" && !e.pending && !e.approve && !e.object && (e.type === "polis/coord" || e.type === "polis/veto")).slice(0, 6), [c]);
  return (
    <>
      <Head title={t("议案", { $ctx: "议事的一区：还在等票的任免、下架" })} serif sub={t("{n} 位协调者 · 新提议需 {k} 票", { n, k: need(n) })}>
        <button type="button" className="em-b light" onClick={() => api.nominate(c)}><Ico name="plus" size={18} />{t("提名协调者")}</button>
      </Head>
      {motions.length ? <div className="em-motions">{motions.map((m) => {
        const voted = m.votes.has(me), obj = objections.get(m.id) || [];
        return (
          <section key={m.id} className={"em-card em-motion" + (voted ? "" : " mine")}>
            <div className="em-mtop"><span className="em-tag light">{t("表决", { $ctx: "议案的方式：要一半的协调者同意" })}</span>{voted ? null : <span className="em-tag seal">{t("待你表态")}</span>}<span className="grow" /><span className="em-sub">{t("剩 {days} 天", { days: daysLeft(m.until, now) })}</span></div>
            <div className="em-mhead"><Face id={m.who} size={48} />
              <span className="grow"><b className="em-serif">{motionTitle(os, m)}</b><span className="m">{t("{who} 提议 · {date}", { who: os.name(m.by), date: when(m.at) })}</span></span></div>
            {m.why ? <p className="em-why" dir="auto">{m.why}</p> : null}
            <Facts os={os} c={c} who={m.who} />
            <div className="em-voters">
              {stewardsOf(c).map((w) => <span key={w} className={"em-voter" + (m.votes.has(w) ? " yes" : "")}><Face id={w} size={24} />{w === me ? t("你", { $ctx: "议案上还没表态的人：就是看页面的这位协调者" }) : os.name(w)} · {m.votes.has(w) ? t("已同意") : t("未表态")}{oneVote(c, w) ? <i className="em-tag light">{t("一票", { $ctx: "角色的标记：建城的人，一票任命、一票否决" })}</i> : null}</span>)}
              <span className="grow" />
              <span className="em-pips" aria-label={t("{have}/{need} 票", { have: m.votes.size, need: m.need })}>{Array.from({ length: m.need }, (_, i) => <i key={i} className={i < m.votes.size ? "on" : ""} />)}<b>{m.votes.size} / {m.need}</b></span>
            </div>
            {obj.length ? <ul className="em-objs">{obj.map((o) => <li key={o.id}><Face id={o.by} size={24} /><span className="grow"><b>{os.name(o.by)}</b>{o.steward ? <i className="em-tag light">{t("协调者")}</i> : null}<span dir="auto">{o.why}</span></span><span className="em-sub">{fmt.ago(o.at)}</span></li>)}</ul> : null}
            <div className="em-mfoot">
              <span className="em-sub">{voted ? t("未表态：{who}", { who: fmt.list(undecided(os, c, m, me)) || "—" }) : ""}</span>
              <span className="grow" />
              {mayVeto(c, me, m) ? <button type="button" className="em-b sm ghost" onClick={() => api.vetoSheet(c, m)}>{t("否决…", { $ctx: "按钮：打开确认页，一票否决这条议案" })}</button>
                : <button type="button" className="em-b sm ghost" onClick={() => api.objectSheet(c, m)}>{t("提出异议…")}</button>}
              {voted && oneVote(c, me) && m.kind === "coord" && !m.on && m.who !== me ? <button type="button" className="em-b sm light" onClick={() => api.removeSheet(c, m.who)}><Ico name="shield" size={16} />{t("卸任…", { $ctx: "按钮：建城的人打开确认页，让这位协调者卸任，签了就生效" })}</button>
                : voted ? <span className="em-tag light">{t("已同意")}</span> : <button type="button" className="em-b sm light" onClick={() => api.approveSheet(c, m)}><Ico name="shield" size={16} />{t("同意…", { $ctx: "按钮：打开确认页，同意这条议案" })}</button>}
            </div>
          </section>);
      })}</div> : <p className="em-empty">{t("暂无进行中的议案")}</p>}
      {past.length ? <Card className="em-past" title={t("最近的任免")} right={<a className="em-more" href={base + "/log"}>{t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })}</a>}><ul className="em-rows">{past.map((e) => (
        <li key={e.id}><Face id={e.by} size={28} /><span className="grow"><b>{os.name(e.by)}</b><span className="m">{logText(os, e)} · {fmt.ago(e.at)}</span></span></li>))}</ul></Card> : null}
    </>
  );
}

/* ---------- 协调者：现任；提名、卸任从这里起（先到确认页） ---------- */
export function Coords({ os, api, c, base }) {
  const all = stewardsOf(c), motions = motionsOf(c);
  const since = (who) => (c.coordLog.get(who) || []).filter((x) => x.on).pop();
  return (
    <>
      <Head title={t("协调者")} serif sub={t("{n} 位 · 任免需 {k} 票", { n: all.length, k: need(all.length) })}>
        <button type="button" className="em-b light" onClick={() => api.nominate(c)}><Ico name="plus" size={18} />{t("提名协调者")}</button>
      </Head>
      <Card className="em-flush"><ul className="em-rows em-pad">{all.map((who) => {
        const x = since(who), out = motions.find((m) => m.kind === "coord" && !m.on && m.who === who);
        return <li key={who}><Face id={who} size={36} />
          <a className="grow em-plain" href={base + "/people/" + who}><b>{os.name(who)}{oneVote(c, who) ? <i className="em-tag seal">{t("一票", { $ctx: "角色的标记：建城的人，一票任命、一票否决" })}</i> : null}{who === api.me ? <i className="em-tag light">{t("本人")}</i> : null}</b>
            <span className="m">{who === c.founder ? t("{date} 建城", { date: when(c.at) }) : x ? t("{who} 任命 · {date}起", { who: os.name(x.by), date: when(x.at) }) : ""}</span></a>
          {out && !oneVote(c, api.me) ? <a className="em-tag seal" href={base + "/council"}>{t("卸任 · 表决中")}</a> : all.length > 1 ? <button type="button" className="em-b sm ghost" onClick={() => api.removeSheet(c, who)}>{t("卸任", { $ctx: "按钮：让这位协调者卸任。自己的一行马上生效；别人的一行是提议或同意，要一半的协调者同意" })}</button> : null}</li>;
      })}</ul></Card>
      <p className="em-quiet"><a className="em-more" href={base + "/charter"}><Ico name="charter" size={16} />{t("城规")}</a></p>
    </>
  );
}

/* ---------- 城的根基：地址与公开、服务器、API 密钥、友城 ---------- */
/* 钥匙那一格：别的应用里「〈城〉还没开〈功能〉 · 去配 ›」点过来（地址是 …/foundations/keys，以前的 …/settings/keys 也转到这里），滚到这一格。
   配了的每一把旁边一个小标记：服务器测的状态（server/keystate.py）；报得出余额的写余额，用不了、没测成的写最近一次的错（供应商的原话）。
   「检测」让服务器当场再测这一把 */
const TONE = { ok: " on", low: " warn", empty: " seal", invalid: " seal" };
const money = (n, cur) => { try { return fmt.number(n, { style: "currency", currency: cur || "USD", maximumFractionDigits: 2 }); } catch (e) { return fmt.number(n, { maximumFractionDigits: 2 }) + " " + (cur || ""); } };
function KeysCard({ api, c, keys, run }) {
  const box = useRef(null);
  useEffect(() => { if (/\/keys\/?$/.test(location.pathname)) box.current?.scrollIntoView({ block: "start" }); }, [c.id]);
  const info = api.keyDetail(c);
  return (
    <div ref={box}><Card title={t("API 密钥")}><ul className="em-rows em-keys">{Object.entries(api.keyKinds()).map(([k, [name, use]]) => {
      const on = !!keys[k], x = on ? info?.[k] : null, st = x?.on ? x.state : "", busy = api.keyBusy(c, k);
      const facts = x?.on ? [x.balance != null ? t("余额 {amount}", { amount: money(x.balance, x.currency), $note: "API 密钥所在账户的余额，带币种" }) : "",
        x.at ? t("检测于 {time}", { time: fmt.stamp(x.at), $note: "time 是月、日、时、分" }) : ""].filter(Boolean).join(" · ") : "";
      return <li key={k} data-key={k}><span className="grow"><b>{name}</b><span className="m">{use}</span>
          {facts ? <span className="m" data-facts>{facts}</span> : null}
          {x?.error && (st === "empty" || st === "invalid" || st === "unreachable") ? <span className="m em-key-err" data-error>{said(x.error)}</span> : null}</span>
        <span className={"em-tag" + (on ? TONE[st] || (st ? "" : " on") : "")} data-state={on ? st || "on" : "off"}>{!on ? t("未配置", { $ctx: "钥匙的状态" }) : st ? keyMark(st) : t("已配置", { $ctx: "钥匙的状态" })}</span>
        {on ? <button type="button" className="em-b sm ghost" disabled={busy} data-probe onClick={run(() => api.keyProbe(c, k))}>{busy ? t("检测中", { $ctx: "按钮：服务器正在检测这把 API 密钥" }) : t("检测", { $ctx: "按钮：让服务器当场检测这把 API 密钥能不能用、余额多少" })}</button> : null}
        <button type="button" className="em-b sm" onClick={run(() => api.keySheet(c, k))}>{on ? t("更换", { $ctx: "按钮：换一把钥匙" }) : t("配置", { $ctx: "按钮：配上钥匙" })}</button></li>;
    })}</ul></Card></div>
  );
}

export function Foundations({ api, c, run }) {
  const keys = api.keyStatus(c);
  const here = hostOf(publicOrigin()), own = c.home && hostOf(c.home) !== here ? c.home : "";
  const rows = api.alliesOf(c);
  const label = { mutual: t("友城", { $ctx: "控制台的一区：建交了的城、来信、等回应的" }), sent: t("待对方确认", { $ctx: "建交的状态：我城认了，对方还没回" }), received: t("待确认", { $ctx: "建交的状态：对方认了我城，等我城回应" }) };
  const order = { received: 0, mutual: 1, sent: 2 };
  return (
    <>
      <Head title={t("城的根基")} serif sub={<span className="em-tag light">{t("一位协调者即可")}</span>} />
      <div className="em-set">
        <div className="em-stack">
          {/* 门口：公开的城列在服务器门口，没有城的新人打开就落在这里，谁都能申请；短名是城的子域名（lib/polis.js 的 polis/open） */}
          <Card title={t("地址与公开")}>
            <ul className="em-rows">
              <li><span className="grow"><b>{t("公开本城", { $ctx: "城的设置：列在服务器门口，谁都能来参观、申请" })}</b></span>
                <span className={"em-tag" + (c.open ? " on" : "")}>{c.open ? t("已公开", { $ctx: "门口的状态：公开" }) : t("未公开", { $ctx: "门口的状态：不公开" })}</span>
                <button type="button" className="em-b sm" onClick={run(() => api.openSheet(c, !c.open))}>{c.open ? t("取消公开", { $ctx: "按钮：不再公开这座城" }) : t("公开", { $ctx: "按钮：公开这座城" })}</button></li>
              {api.door()?.home?.id === c.id ? <li><span className="grow"><b>{api.door().base}</b></span><span className="em-tag on">{t("主域名", { $ctx: "门口的标记：服务器自己的域名归这座城" })}</span></li> : null}
              <li><span className="grow"><b>{c.slug ? c.slug + "." + (api.door()?.base || shownHost()) : t("未设置短名")}</b></span>
                <button type="button" className="em-b sm" onClick={() => api.slug(c)}>{c.slug ? t("修改", { $ctx: "按钮：改城的短名" }) : t("设置", { $ctx: "按钮：给城起一个短名（子域名）" })}</button></li>
            </ul></Card>
          {/* 城的记录总在页面所在的这台服务器上；城自己的服务器是再加的一台，两台都发、都收（services/relay） */}
          <Card title={t("服务器")} right={own ? null : <button type="button" className="em-b sm" onClick={run(() => api.home(c))}><Ico name="plus" size={16} />{t("添加", { $ctx: "按钮：给这座城再加一台自己的服务器" })}</button>}>
            <ul className="em-rows">
              <li><span className="grow"><b>{here}</b></span><span className="em-tag">{t("公共", { $ctx: "服务器的标记：页面所在、大家共用的这台" })}</span></li>
              {own ? <li><span className="grow"><b>{hostOf(own)}</b></span><span className="em-tag on">{t("自有", { $ctx: "服务器的标记：这座城自己的服务器" })}</span>
                <button type="button" className="em-b sm" onClick={run(() => api.home(c))}>{t("修改", { $ctx: "按钮：改城的服务器" })}</button></li> : null}
            </ul></Card>
        </div>
        <div className="em-stack">
          {keys ? <KeysCard {...{ api, c, keys, run }} /> : null}
          {/* 友城：两边都签了的、我城认了等对方的、对方来信等我城的 */}
          <Card title={t("友城", { $ctx: "控制台的一区：建交了的城、来信、等回应的" })} right={<button type="button" className="em-b sm" onClick={() => api.allySheet(c)}><Ico name="plus" size={16} />{t("建交")}</button>}>
            {rows.length ? <ul className="em-rows">{[...rows].sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name)).map((a) => (
              <li key={a.id}><Raw html={a.city ? cityMark(a.city, 32) : sigil(a.id, 32)} />
                <span className="grow"><b>{a.name || acct(a.id)}</b><span className="m">{[a.url ? hostOf(a.url) : "", a.city ? t("{n} 位居民", { n: a.city.members.size }) : ""].filter(Boolean).join(" · ")}</span></span>
                <span className={"em-tag" + (a.state === "mutual" ? " on" : "")}>{label[a.state]}</span>
                {a.state === "received"
                  ? <button type="button" className="em-b sm light" onClick={run(() => api.ally(c, a, true))}>{t("同意", { $ctx: "按钮：对方来信建交，我城也签一条" })}</button>
                  : <button type="button" className="em-b sm ghost" onClick={run(() => api.ally(c, a, false))}>{a.state === "mutual" ? t("断交") : t("撤回")}</button>}</li>))}</ul>
              : <p className="em-quiet">{t("暂无友城")}</p>}
          </Card>
        </div>
      </div>
    </>
  );
}

/* ---------- 城规：按 lib/polis.js 里真在用的数写出来，全城可见 ---------- */
const TIER = () => ({ half: t("过半同意", { $ctx: "城规一条的标记：要一半的协调者同意" }), founder: t("一票", { $ctx: "角色的标记：建城的人，一票任命、一票否决" }), one: t("一位协调者即可"), self: t("本人", { $ctx: "城规一条的标记：本人决定" }), all: t("通用", { $ctx: "城规一条的标记：对谁都适用" }) });
export function Charter({ c }) {
  const list = charterOf(c), tier = TIER();
  return (
    <article className="em-charter">
      <header><span className="em-tag light">{t("全城可见")}</span><h1 className="em-serif">{t("{city} · 城规", { city: c.name })}</h1></header>
      {list.map((x, i) => (
        <section key={i} className="em-art">
          <h3 className="em-serif">{t("第 {n} 条", { n: i + 1, $ctx: "城规的条目编号" })}</h3>
          <div><b>{x.title}<i className={"em-tier " + x.tier}>{tier[x.tier]}</i></b><p>{x.text}</p></div>
        </section>))}
    </article>
  );
}
