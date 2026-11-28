// 授权 (grants), 城的资料 (profile), and 城志 (log) sections for coordinators.
import { iconTypeOf } from "@pol/contract/logo";
import { homeTitle } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useMemo, useState } from "react";
import type { EmbassyCity } from "../model.ts";
import type { Desk } from "./face.ts";
import { DAY, grants } from "./lib/people.ts";
import { Card, CityMark, Editable, Face, Head, Ico, KINDS, logText, when } from "./parts.tsx";

/* ---------- 授权: inviters and curators (one coordinator settles it; coordinators are a proposal's) ---------- */
export function Grants({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, run, open, props, closed } = desk;
  const g = useMemo(() => grants(c), [c]);
  const since = (x: { readonly by: string; readonly at: number }): string =>
    x.by ? t("{who} 任命 · {date}起", { who: names.of(x.by), date: when(x.at) }) : t("{date}起", { date: when(x.at) });
  const dismiss = (who: string, kind: "curator" | "inviter") => run(() => props.appoint(who, kind, false));
  const off = (): string => t("卸任", { $ctx: "按钮：策展人、邀请人那一行，让这个人卸任，一位协调者就能决定" });
  return (
    <>
      <Head
        title={t("授权", { $ctx: "控制台的一区：任命、卸任邀请人和策展人" })}
        sub={<span className="em-tag on">{t("一位协调者即可")}</span>}
      >
        <a className="em-more" href={`${base}/coords`}>
          <Ico name="shield" size={16} />
          {t("协调者的任免在议事")}
        </a>
      </Head>
      <div className="em-grants">
        <Card
          className="em-grant"
          title={
            <>
              {t("邀请人")}
              <span className="em-caps">
                <i>{t("开设邀请链接")}</i>
                <i>{t("撤回自己开的")}</i>
              </span>
            </>
          }
          right={
            closed ? null : (
              <button type="button" className="em-b sm primary" onClick={() => open({ kind: "pick", for: "inviter" })}>
                <Ico name="plus" size={16} />
                {t("任命邀请人")}
              </button>
            )
          }
        >
          {g.inviters.length ? (
            <ul className="em-rows">
              {g.inviters.map((x) => (
                <li key={x.who}>
                  <Face id={x.who} size={34} />
                  <a className="grow em-plain" href={`${base}/people/${x.who}`}>
                    <b>{names.of(x.who)}</b>
                    <span className="m">{since(x)}</span>
                  </a>
                  <span className="em-gstat">
                    <b>{x.brought}</b>
                    <span>{t("经其入城", { $ctx: "授权页的一个数：凭这位邀请人的邀请入城的人数" })}</span>
                  </span>
                  <span className="em-gstat">
                    <b>{x.live}</b>
                    <span>{t("有效链接")}</span>
                  </span>
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={dismiss(x.who, "inviter")}>
                      {off()}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("暂无邀请人")}</p>
          )}
        </Card>
        <Card
          className="em-grant"
          title={
            <>
              {t("策展人")}
              <span className="em-caps">
                <i>{t("审核本城活动")}</i>
                <i>{t("城的日历")}</i>
                <i>{t("常用地点")}</i>
              </span>
            </>
          }
          right={
            closed ? null : (
              <button type="button" className="em-b sm primary" onClick={() => open({ kind: "pick", for: "curator" })}>
                <Ico name="plus" size={16} />
                {t("任命策展人")}
              </button>
            )
          }
        >
          {g.curators.length ? (
            <ul className="em-rows">
              {g.curators.map((x) => (
                <li key={x.who}>
                  <Face id={x.who} size={34} />
                  <a className="grow em-plain" href={`${base}/people/${x.who}`}>
                    <b>{names.of(x.who)}</b>
                    <span className="m">{since(x)}</span>
                  </a>
                  <span className="em-gstat">
                    <b>{x.reviewed}</b>
                    <span>{t("近 30 天审核")}</span>
                  </span>
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={dismiss(x.who, "curator")}>
                      {off()}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("暂无策展人")}</p>
          )}
        </Card>
      </div>
    </>
  );
}

/* ---------- 城的资料: the name, the tagline, the description, the logo, whether the city is listed, and how a search engine shows it ---------- */
export function Profile({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, open, props, closed } = desk;
  // The city's public address, as the interface plugin's apply knows it (lib/site.ts): read once.
  const { origin } = props;
  const site = useMemo(() => origin(), [origin]);
  const save =
    (key: "name" | "tagline" | "about") =>
    async (value: string): Promise<boolean | string> => {
      if (key === "name" && !value.trim()) return t("城的名称不能为空");
      try {
        await props.edit(key, value.trim());
        return true;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
  return (
    <>
      <Head title={t("城的资料")} />
      <div className="em-set">
        <Card title={t("外观")}>
          {/* A closed city (zumind 0184): its card as it stands, with no logo to change and nothing to edit */}
          <div className="em-look">
            {closed ? (
              <span className="em-logo">
                <CityMark c={c} size={88} />
              </span>
            ) : (
              <button type="button" className="em-logo" aria-label={t("城的标志")} onClick={() => open({ kind: "logo" })}>
                <CityMark c={c} size={88} />
              </button>
            )}
            {closed ? (
              <div className="grow">
                <h2 className="em-cname">{c.name}</h2>
                {c.tagline ? <p className="em-tagline">{c.tagline}</p> : null}
                {c.about ? <p className="em-about">{c.about}</p> : null}
                <p className="em-quiet">{t("{date} 建城 · {n} 位居民", { date: when(c.at), n: c.members.size })}</p>
              </div>
            ) : (
              <div className="grow">
                <Editable as="h2" className="em-cname" value={c.name} onSave={save("name")} ph={t("城的名称")} max={40} t={t} />
                {/* pol: the tagline after the name on the home page's title (zumind 0180). */}
                <Editable as="p" className="em-tagline" value={c.tagline} onSave={save("tagline")} ph={t("城的副标题")} max={60} t={t} />
                <Editable as="p" className="em-about" value={c.about} onSave={save("about")} ph={t("城的简介")} max={200} multi t={t} />
                <p className="em-quiet">{t("{date} 建城 · {n} 位居民", { date: when(c.at), n: c.members.size })}</p>
              </div>
            )}
          </div>
        </Card>
        {/* pol: V0.2's 地址与公开, its 公开本城 row only: whether the city index lists the city, on the city's card
            (zumind 0153), and with it whether search engines may index the city's pages (zumind 0173). pol has no short
            names and no door of its own, so V0.2's short-name row and 主域名 are left out. */}
        <Card title={t("地址与公开")}>
          <ul className="em-rows">
            <li>
              <span className="grow">
                <b>{t("公开本城", { $ctx: "城的设置：列在服务器门口，谁都能来参观、申请" })}</b>
                <span className="em-say">{c.open ? t("列在服务器门口，搜索引擎可以收录") : t("不列在服务器门口，搜索引擎不收录")}</span>
              </span>
              <span className={`em-tag${c.open ? " on" : ""}`}>
                {c.open ? t("已公开", { $ctx: "门口的状态：公开" }) : t("未公开", { $ctx: "门口的状态：不公开" })}
              </span>
              {closed ? null : (
                <button type="button" className="em-b sm" onClick={() => open({ kind: "listing", on: !c.open })}>
                  {c.open ? t("取消公开", { $ctx: "按钮：不再公开这座城" }) : t("公开", { $ctx: "按钮：公开这座城" })}
                </button>
              )}
            </li>
          </ul>
        </Card>
        <Preview c={c} t={t} site={site} />
        <Closing desk={desk} />
        {/* pol: V0.2's 申请 card (application link and note) is left out until pol has a record for them; whether
            joins are admitted at once is set under 入城. */}
      </div>
    </>
  );
}

/**
 * pol: closing the city and opening it again (zumind 0184), on the city's card. Closing is pressed twice, as leaving a
 * city is in 设置; once closed, the city can be viewed and not changed, and the row opens it again.
 */
function Closing({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, run, props } = desk;
  const [sure, setSure] = useState(false);
  const open = c.closed === 0;
  // What a press throws is said at the foot of the page (Desk.run).
  const press = run(async () => {
    if (open && !sure) return setSure(true);
    await props.setClosed(open);
    setSure(false);
  });
  return (
    <Card className="em-closing">
      <ul className="em-rows">
        <li>
          <span className="grow">
            <b>{open ? t("关闭本城") : t("{date}关闭", { date: when(c.closed) })}</b>
            <span className="em-say">{open ? t("关闭后只能查看，不能修改；数据留在每个人的设备上") : t("本城已关闭，只能查看")}</span>
          </span>
          <button type="button" className="em-b sm" onClick={() => void press()}>
            {!open ? t("重开本城") : sure ? t("再点一次：关闭{name}", { name: c.name }) : t("关闭本城…")}
          </button>
        </li>
      </ul>
    </Card>
  );
}

/** pol's own icon, the page's when the city's logo is not one a search engine takes as a site's icon. */
const POL_ICON = "/icon-192.png";

/**
 * The city as a search engine lists it (zumind 0173): what the host writes into the page's head, from the city's card.
 * The site's name is the city's name; the title its name and tagline, as its home page's (zumind 0180); the
 * description its description. The icon is the city's logo
 * when a search engine takes it as a site's icon (a square PNG or JPEG, zumind 0180; @pol/contract/logo, as the host
 * decides), else pol's. A city off the public list tells search engines not to index it, so there is no result to show.
 */
function Preview({ c, t, site }: { readonly c: EmbassyCity; readonly t: Desk["t"]; readonly site: string }): ReactNode {
  const icon = useMemo(() => (iconTypeOf(c.logo) === undefined ? POL_ICON : c.logo), [c.logo]);
  return (
    <Card className="em-serp-card" title={t("搜索结果预览")}>
      {c.open ? (
        <>
          <div className="em-serp">
            <div className="em-serp-site">
              <img className="em-serp-icon" src={icon} width={26} height={26} alt="" draggable={false} />
              <span>
                <b>{c.name}</b>
                <i>{site}</i>
              </span>
            </div>
            <div className="em-serp-title">{homeTitle(c.name, c.tagline)}</div>
            {c.about ? (
              <div className="em-serp-desc">{c.about}</div>
            ) : (
              <div className="em-serp-desc none">{t("未填写城的简介，搜索结果中没有说明文字")}</div>
            )}
          </div>
          <p className="em-quiet em-serp-note">{t("取自城的名称、副标题和简介。搜索引擎更新需要数天至数周，实际显示由搜索引擎决定")}</p>
        </>
      ) : (
        <p className="em-quiet">{t("本城未公开，搜索引擎不收录")}</p>
      )}
    </Card>
  );
}

/* ---------- 城志: what was signed, newest first ---------- */
export function Log({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, names, props } = desk;
  const kind = props.useStore((s) => s.logKind);
  const q = props.useStore((s) => s.logQuery);
  const limit = props.useStore((s) => s.logLimit);
  const all = props.useEmbassy((s) => s.log);
  const needle = q.trim().toLowerCase();
  const shown = all
    .filter((e) => !kind || e.kind === kind)
    .filter((e) => !needle || names.of(e.by).toLowerCase().includes(needle) || logText(t, names, e).toLowerCase().includes(needle));
  const kinds = KINDS(t);
  const label = Object.fromEntries(kinds);
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - DAY).toDateString();
  const day = (at: number): string => {
    const d = new Date(at).toDateString();
    return d === today ? t("今天") : d === yesterday ? t("昨天") : fmt.date(at);
  };
  const out: ReactNode[] = [];
  let last = "";
  for (const e of shown.slice(0, limit)) {
    const d = day(e.at);
    if (d !== last) {
      out.push(
        <li key={`d${e.id}`} className="em-day">
          {d}
        </li>,
      );
      last = d;
    }
    out.push(
      <li key={e.id}>
        <div className="em-logrow">
          <span className="em-time">{new Date(e.at).toTimeString().slice(0, 5)}</span>
          <span className="em-what">
            <Face id={e.by} size={26} />
            <span>
              <b>{names.of(e.by)}</b> {logText(t, names, e)}
            </span>
          </span>
          <span className="em-tag">{label[e.kind]}</span>
          <span className="em-seal" title={t("签名已验证")}>
            <Ico name="seal" size={18} />
          </span>
        </div>
      </li>,
    );
  }
  return (
    <>
      <Head title={t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })} sub={fmt.number(all.length)} />
      <div className="em-tools">
        <label className="em-search">
          <Ico name="search" size={18} />
          <input
            type="search"
            value={q}
            onChange={(e) => props.actions.setLogQuery(e.target.value)}
            placeholder={t("搜索成员或操作")}
            aria-label={t("搜索成员或操作")}
          />
        </label>
        <div className="em-chips">
          {kinds.map(([k, l]) => (
            <button
              key={k || "all"}
              type="button"
              className={`em-chip${kind === k ? " on" : ""}`}
              aria-pressed={kind === k}
              onClick={() => props.actions.setLogKind(k)}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      {shown.length ? (
        <div className="em-card em-flush">
          <ul className="em-log">{out}</ul>
        </div>
      ) : (
        <p className="em-empty">{t("暂无记录")}</p>
      )}
      {shown.length > limit ? (
        <button type="button" className="em-fold" onClick={() => props.actions.moreLog()}>
          {t("再显示 {n} 条", { n: Math.min(200, shown.length - limit) })}
          <Ico name="down" size={16} />
        </button>
      ) : null}
    </>
  );
}
