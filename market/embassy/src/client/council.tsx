import { fmt } from "@pol/ui/helpers";
import { Switch } from "@pol/ui-kit/switch";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import type { Embassy, EmbassyCity } from "../model.ts";
import { type Desk, personSegment, type T } from "./face.ts";
import { APPROVE_DAYS, motionsOf, need, stewardsOf } from "./lib/polis.ts";
import { APP_KEYS, Card, CITY_SVC, daysLeft, Face, Head, Ico, KEYS, keyMark, logText, motionTitle, SOCIAL_NAMES, when } from "./parts.tsx";
import { Facts } from "./sheets.tsx";
import { undecided } from "./work.tsx";

const SEP = " · ";

export function Motions({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, me, open, props, closed } = desk;
  const now = Date.now();
  const motions = motionsOf(c, now);
  const n = stewardsOf(c).length;
  const log = props.useEmbassy((s) => s.log);
  const past = useMemo(
    () => log.filter((e) => e.kind === "coord" && !e.pending && !e.approve && e.type === "polis/coord").slice(0, 6),
    [log],
  );
  return (
    <>
      <Head
        title={t("议案", { $ctx: "议事的一区：还在等票的任免、下架" })}
        serif
        sub={t("{n} 位协调者 · 新提议需 {k} 票", { n, k: need(n) })}
      >
        {closed ? null : (
          <button type="button" className="em-b primary" onClick={() => open({ kind: "pick", for: "nominate" })}>
            <Ico name="plus" size={18} />
            {t("提名协调者")}
          </button>
        )}
      </Head>
      {motions.length ? (
        <div className="em-motions">
          {motions.map((m) => {
            const voted = m.votes.has(me);
            return (
              <section key={m.id} className={`em-card em-motion${voted ? "" : " mine"}`}>
                <div className="em-mtop">
                  <span className="em-tag light">{t("表决", { $ctx: "议案的方式：要一半的协调者同意" })}</span>
                  {voted ? null : <span className="em-tag seal">{t("待你表态")}</span>}
                  <span className="grow" />
                  <span className="em-sub">{t("剩 {days} 天", { days: daysLeft(m.until, now) })}</span>
                </div>
                <div className="em-mhead">
                  <Face id={m.who} size={48} />
                  <span className="grow">
                    <b className="em-serif">{motionTitle(t, names, m)}</b>
                    <span className="m">{t("{who} 提议 · {date}", { who: names.of(m.by), date: when(m.at) })}</span>
                  </span>
                </div>
                {m.why ? (
                  <p className="em-why" dir="auto">
                    {m.why}
                  </p>
                ) : null}
                <Facts t={t} names={names} c={c} who={m.who} />
                <div className="em-voters">
                  {stewardsOf(c).map((w) => (
                    <span key={w} className={`em-voter${m.votes.has(w) ? " yes" : ""}`}>
                      <Face id={w} size={24} />
                      {w === me ? t("你", { $ctx: "议案上还没表态的人：就是看页面的这位协调者" }) : names.of(w)}
                      {SEP}
                      {m.votes.has(w) ? t("已同意") : t("未表态")}
                    </span>
                  ))}
                  <span className="grow" />
                  {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the pips are read out as the count they draw */}
                  <span className="em-pips" aria-label={t("{have}/{need} 票", { have: m.votes.size, need: m.need })}>
                    {Array.from({ length: m.need }, (_, i) => i + 1).map((n) => (
                      <i key={n} className={n <= m.votes.size ? "on" : ""} />
                    ))}
                    <b>
                      {m.votes.size} / {m.need}
                    </b>
                  </span>
                </div>
                <div className="em-mfoot">
                  <span className="em-sub">{voted ? t("未表态：{who}", { who: fmt.list(undecided(t, names, c, m, me)) || "—" }) : ""}</span>
                  <span className="grow" />
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={() => open({ kind: "object", motion: m })}>
                      {t("提出异议…")}
                    </button>
                  )}
                  {voted ? (
                    <span className="em-tag light">{t("已同意")}</span>
                  ) : closed ? null : (
                    <button type="button" className="em-b sm primary" onClick={() => open({ kind: "approve", motion: m })}>
                      <Ico name="shield" size={16} />
                      {t("同意…", { $ctx: "按钮：打开确认页，同意这条议案" })}
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <p className="em-empty">{t("暂无进行中的议案")}</p>
      )}
      {past.length ? (
        <Card
          className="em-past"
          title={t("最近的任免")}
          right={
            <a className="em-more" href={`${base}/log`}>
              {t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })}
            </a>
          }
        >
          <ul className="em-rows">
            {past.map((e) => (
              <li key={e.id}>
                <Face id={e.by} size={28} />
                <span className="grow">
                  <b>{names.of(e.by)}</b>
                  <span className="m">
                    {logText(t, names, e)}
                    {SEP}
                    {fmt.ago(e.at)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}

export function Coords({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, me, open, closed } = desk;
  const all = stewardsOf(c);
  const motions = motionsOf(c);
  const since = (who: string) => (c.coordLog.get(who) ?? []).filter((x) => x.on).pop();
  return (
    <>
      <Head title={t("协调者")} serif sub={t("{n} 位 · 任免需 {k} 票", { n: all.length, k: need(all.length) })}>
        {closed ? null : (
          <button type="button" className="em-b primary" onClick={() => open({ kind: "pick", for: "nominate" })}>
            <Ico name="plus" size={18} />
            {t("提名协调者")}
          </button>
        )}
      </Head>
      <Card className="em-flush">
        <ul className="em-rows em-pad">
          {all.map((who) => {
            const x = since(who);
            const out = motions.find((m) => m.kind === "coord" && !m.on && m.who === who);
            return (
              <li key={who}>
                <Face id={who} size={36} />
                <a className="grow em-plain" href={`${base}/people/${personSegment(c, names, who)}`}>
                  <b>
                    {names.of(who)}
                    {who === me ? <i className="em-tag light">{t("本人")}</i> : null}
                  </b>
                  <span className="m">{x ? t("{who} 任命 · {date}起", { who: names.of(x.by), date: when(x.at) }) : ""}</span>
                </a>
                {out ? (
                  <a className="em-tag seal" href={`${base}/council`}>
                    {t("卸任 · 表决中")}
                  </a>
                ) : all.length > 1 && !closed ? (
                  <button type="button" className="em-b sm ghost" onClick={() => open({ kind: "remove", who })}>
                    {t("卸任", {
                      $ctx: "按钮：让这位协调者卸任。自己的一行马上生效；别人的一行是提议或同意，要一半的协调者同意",
                    })}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Card>
      <p className="em-quiet">
        <a className="em-more" href={`${base}/charter`}>
          <Ico name="charter" size={16} />
          {t("城规")}
        </a>
      </p>
    </>
  );
}

const TONE: Readonly<Record<string, string>> = { ok: " on", low: " warn", empty: " seal", invalid: " seal" };
const NO_APPS: NonNullable<Embassy["apps"]> = {};

function KeysCard({ desk, keyed }: { readonly desk: Desk; readonly keyed: boolean }): ReactNode {
  const { t, run, open, props, closed } = desk;
  const held = props.useEmbassy((s) => s.keys);
  const apps = props.useEmbassy((s) => s.apps ?? NO_APPS);
  const probing = props.useProbing((p) => p);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (keyed) box.current?.scrollIntoView({ block: "start" });
  }, [keyed]);
  return (
    <div ref={box}>
      <Card title={t("API 密钥")}>
        <ul className="em-rows em-keys">
          {Object.entries(KEYS(t))
            .filter(([k]) => k in held)
            .map(([k, [name, use]]) => {
              const x = held[k];
              const on = !!x && x.state !== "missing";
              const st = on && x ? x.state : "";
              const busy = probing.has(k);
              const from = on && x ? (x.from === "city" ? t("本城密钥") : x.from === "host" ? t("主机密钥") : "") : "";
              const bal =
                on && x?.balance
                  ? t("余额 {amount}", {
                      amount: x.currency ? `${x.currency} ${x.balance}` : x.balance,
                      $note: "API 密钥所在账户的余额，带币种",
                    })
                  : "";
              const checked = on && x?.at ? t("检测于 {time}", { time: fmt.stamp(x.at), $note: "time 是月、日、时、分" }) : "";
              const facts = [from, x?.model ?? "", bal, checked].filter(Boolean).join(SEP);
              return (
                <li key={k} data-key={k}>
                  <span className="grow">
                    <b>{name}</b>
                    <span className="m">{use}</span>
                    {facts ? (
                      <span className="m em-key-facts" data-facts>
                        {facts}
                      </span>
                    ) : null}
                  </span>
                  <span className={`em-tag${on ? TONE[st] || (st ? "" : " on") : ""}`} data-state={on ? st || "on" : "off"}>
                    {!on ? t("未配置", { $ctx: "钥匙的状态" }) : st ? keyMark(t, st) : t("已配置", { $ctx: "钥匙的状态" })}
                  </span>
                  {on ? (
                    <button type="button" className="em-b sm ghost" disabled={busy} data-probe onClick={run(() => props.probeKey(k))}>
                      {busy
                        ? t("检测中", { $ctx: "按钮：服务器正在检测这把 API 密钥" })
                        : t("检测", { $ctx: "按钮：让服务器当场检测这把 API 密钥能不能用、余额多少" })}
                    </button>
                  ) : null}
                  {closed ? null : (
                    <button type="button" className="em-b sm" onClick={() => open({ kind: "key", key: k })}>
                      {on ? t("更换", { $ctx: "按钮：换一把钥匙" }) : t("配置", { $ctx: "按钮：配上钥匙" })}
                    </button>
                  )}
                </li>
              );
            })}
          {Object.entries(APP_KEYS(t))
            .filter(([p]) => p in apps)
            .map(([p, [name, use]]) => {
              const parts = apps[p] ?? [];
              const on = parts.length > 0 && parts.every((k) => k.set);
              const from = parts.some((k) => k.from === "city") ? t("本城密钥") : parts.some((k) => k.from === "host") ? t("主机密钥") : "";
              return (
                <li key={p} data-app={p}>
                  <span className="grow">
                    <b>{name}</b>
                    <span className="m">{use}</span>
                    {on && from ? (
                      <span className="m em-key-facts" data-facts>
                        {from}
                      </span>
                    ) : null}
                  </span>
                  <span className={`em-tag${on ? " on" : ""}`} data-state={on ? "on" : "off"}>
                    {on ? t("已配置", { $ctx: "钥匙的状态" }) : t("未配置", { $ctx: "钥匙的状态" })}
                  </span>
                  {closed ? null : (
                    <button type="button" className="em-b sm" onClick={() => open({ kind: "app", key: p })}>
                      {on ? t("更换", { $ctx: "按钮：换一把钥匙" }) : t("配置", { $ctx: "按钮：配上钥匙" })}
                    </button>
                  )}
                </li>
              );
            })}
        </ul>
      </Card>
    </div>
  );
}

const NO_SWITCHES: NonNullable<Embassy["switches"]> = [];
const NO_SOCIAL_ACCOUNTS: NonNullable<Embassy["socialAccounts"]> = [];
const NO_SOCIAL_GRANTS: NonNullable<Embassy["socialGrants"]> = [];

function SocialAccountsCard({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, names, open, props, closed } = desk;
  const accounts = props.useEmbassy((s) => s.socialAccounts ?? NO_SOCIAL_ACCOUNTS);
  const grants = props.useEmbassy((s) => s.socialGrants ?? NO_SOCIAL_GRANTS);
  const grantOf = (platform: string, id: string) => grants.find((g) => g.platform === platform && g.account === id);
  return (
    <div data-social-card="">
      <Card
        title={t("城邦社交账号")}
        right={
          closed ? null : (
            <button type="button" className="em-b sm primary" data-social-add="" onClick={() => open({ kind: "socialConnect" })}>
              <Ico name="plus" size={16} />
              {t("绑定账号")}
            </button>
          )
        }
      >
        {accounts.length ? (
          <ul className="em-rows em-keys">
            {accounts.map((a) => {
              const grant = grantOf(a.platform, a.id);
              const sharedTo = grant
                ? [...(grant.roles.includes("curator") ? [t("策展人")] : []), ...grant.members.map((d) => names.of(d))]
                : [];
              return (
                <li key={`${a.platform}:${a.id}`} data-social-account={`${a.platform}:${a.id}`}>
                  <span className="grow">
                    <b>{`${SOCIAL_NAMES[a.platform]} · @${a.handle || a.name}`}</b>
                    <span className="m em-key-facts">
                      {sharedTo.length ? t("协调者及 {who} 可发帖", { who: fmt.list(sharedTo) }) : t("仅协调者可发帖")}
                      {grant ? (
                        <>
                          {" "}
                          <Unsent pending={grant.pending} />
                        </>
                      ) : null}
                    </span>
                  </span>
                  {a.broken ? <span className="em-tag seal">{t("需重连")}</span> : null}
                  {closed ? null : (
                    <>
                      {a.broken ? (
                        <button
                          type="button"
                          className="em-b sm"
                          data-social-reconnect={`${a.platform}:${a.id}`}
                          onClick={() => open({ kind: "socialConnect", platform: a.platform })}
                        >
                          {t("重连")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="em-b sm"
                        data-social-grant={`${a.platform}:${a.id}`}
                        onClick={() => open({ kind: "socialGrant", account: a })}
                      >
                        {t("分配权限")}
                      </button>
                      <button
                        type="button"
                        className="em-b sm ghost"
                        data-social-out={`${a.platform}:${a.id}`}
                        onClick={() => open({ kind: "socialDisconnect", account: a })}
                      >
                        {t("解绑")}
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="em-quiet">{t("将组织的社交账号绑入本城，协调者可分配给指定成员在「发布」中共同管理。")}</p>
        )}
      </Card>
    </div>
  );
}

function ServicesCard({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, run, open, props, closed } = desk;
  const active = props.useEmbassy((s) => s.services ?? []);
  const switches = props.useEmbassy((s) => s.switches ?? NO_SWITCHES);
  const busy = props.useSwitching((p) => p);
  const known = CITY_SVC(t);
  const rows: readonly (readonly [string, string, string, string])[] = [
    ...known,
    ...switches.filter((w) => !known.some(([id]) => id === w.id)).map((w) => [w.id, w.id, "", ""] as const),
  ];
  const offered = new Map(switches.map((w) => [w.id, w]));
  const isOn = (id: string): boolean => offered.get(id)?.on ?? active.includes(id);
  return (
    <Card title={t("主机服务")} right={<span className="em-cnt">{`${rows.filter(([id]) => isOn(id)).length} / ${rows.length}`}</span>}>
      <ul className="em-rows em-svcs">
        {rows.map(([id, name, use]) => {
          const on = isOn(id);
          const own = offered.get(id);
          return (
            <li key={id} data-svc={id} className={on || own ? "" : "done"}>
              <span className="grow">
                <b>{name}</b>
                {use ? <span className="m">{use}</span> : null}
                {own ? null : (
                  <span className="m em-key-facts" data-fixed="">
                    {t("由服务器运营者决定", { $ctx: "主机服务的一行：这项服务开不开由运营服务器的人在配置里定，协调者不能开关" })}
                  </span>
                )}
              </span>
              {own && !closed ? (
                <Switch
                  checked={on}
                  disabled={busy.has(id)}
                  aria-label={name}
                  data-switch={id}
                  onCheckedChange={(next) => (next ? void run(() => props.setService(id, true))() : open({ kind: "service", id }))}
                />
              ) : (
                <span className={`em-tag${on ? " on" : ""}`}>{on ? t("已启用") : t("未启用")}</span>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function Foundations({ desk, keyed }: { readonly desk: Desk; readonly keyed: boolean }): ReactNode {
  const { t, props } = desk;
  const some = props.useEmbassy((s) => Object.keys(s.keys).length > 0 || Object.keys(s.apps ?? {}).length > 0);
  const showSocial = props.useEmbassy((s) => {
    const sw = (s.switches ?? NO_SWITCHES).find((w) => w.id === "social");
    const on = sw ? sw.on : (s.services ?? []).includes("social");
    return on || (s.socialAccounts?.length ?? 0) > 0 || (s.socialGrants?.length ?? 0) > 0;
  });
  return (
    <>
      <Head
        title={t("服务与密钥", { $ctx: "大使馆的一区：本城主机上的 AI、转写服务和它们的密钥" })}
        sub={<span className="em-tag light">{t("一位协调者即可")}</span>}
      />
      <div className="em-set">
        <div className="em-stack">
          {some ? (
            <KeysCard desk={desk} keyed={keyed} />
          ) : (
            <Card title={t("API 密钥")}>
              <p className="em-quiet">{t("本城的主机没有运行需要密钥的服务。")}</p>
            </Card>
          )}
        </div>
        <div className="em-stack">
          <ServicesCard desk={desk} />
          {showSocial ? <SocialAccountsCard desk={desk} /> : null}
        </div>
      </div>
    </>
  );
}

type Tier = "half" | "one" | "self" | "all";
function charterOf(t: T, c: EmbassyCity): readonly { readonly tier: Tier; readonly title: string; readonly text: string }[] {
  const n = stewardsOf(c).length;
  const k = need(n);
  return [
    {
      tier: "half",
      title: t("门限", { $ctx: "城规的一条：任免协调者要几票" }),
      text: t("任命、卸任协调者，需提议时协调者人数的一半加一同意（向下取整）；现有 {n} 位协调者，需 {k} 票", { n, k }),
    },
    {
      tier: "half",
      title: t("时效", { $ctx: "城规的一条：议案多久过期" }),
      text: t("议案提出后 {days} 天内未达门限即过期；同一件事的议案并成一条，后提的算同意", { days: APPROVE_DAYS }),
    },
    {
      tier: "one",
      title: t("日常事务", { $ctx: "城规的一条：哪些事一位协调者签了就算" }),
      text: t("准入；签发邀请；任命、卸任邀请人和策展人"),
    },
    {
      tier: "self",
      title: t("本人卸任", { $ctx: "城规的一条" }),
      text: t("任何人都可以卸任自己的身份，立即生效；最后一位协调者卸任后，本城没有协调者，直到城重新任命；任何人不能任命自己"),
    },
    {
      tier: "all",
      title: t("任命", { $ctx: "城规的一条：被任命的人要满足什么" }),
      text: t("被任命为协调者、策展人、邀请人的，须是本城居民；离开本城即卸任全部身份"),
    },
    {
      tier: "all",
      title: t("邀请", { $ctx: "城规的一条：邀请链接的上限" }),
      text: t("一份邀请准入一个人，没有期限；只有开邀请的人能撤回"),
    },
    {
      tier: "all",
      title: t("城", { $ctx: "城规的一条：城的运营者" }),
      text: t("持有城的密钥的运营者可随时准入、任命、卸任任何人；这些记录以城的身份签名，人人看得到"),
    },
  ];
}

export function Charter({ c, t }: { readonly c: EmbassyCity; readonly t: T }): ReactNode {
  const list = charterOf(t, c);
  const tier: Readonly<Record<Tier, string>> = {
    half: t("过半同意", { $ctx: "城规一条的标记：要一半的协调者同意" }),
    one: t("一位协调者即可"),
    self: t("本人", { $ctx: "城规一条的标记：本人决定" }),
    all: t("通用", { $ctx: "城规一条的标记：对谁都适用" }),
  };
  return (
    <article className="em-charter">
      <header>
        <span className="em-tag light">{t("全城可见")}</span>
        <h2 className="em-serif">{t("{city} · 城规", { city: c.name })}</h2>
      </header>
      {list.map((x, i) => (
        <section key={x.title} className="em-art">
          <h3 className="em-serif">{t("第 {n} 条", { n: i + 1, $ctx: "城规的条目编号" })}</h3>
          <div>
            <b>
              {x.title}
              <i className={`em-tier ${x.tier}`}>{tier[x.tier]}</i>
            </b>
            <p>{x.text}</p>
          </div>
        </section>
      ))}
    </article>
  );
}
