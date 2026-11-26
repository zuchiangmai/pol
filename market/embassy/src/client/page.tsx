// 大使馆's page: the city's admin workbench (owner 2026-11-20: 「类似于一个后台配置的工作台，分门别类的处理逐个事务」),
// one list in groups: 概览 (what waits), 人 (入城, 居民, 授权, 协调者, 议案), 城 (城的资料, 本城的应用, 城规), 主机 (服务与密钥),
// 记录 (城志). Wide: the groups down the left. Phone: 概览, 入城, 居民 and 全部 at the foot; 全部 lists every section in its
// group. An inviter who is not a coordinator has 邀请 and 城规 only (inviter.tsx). What pol cannot do yet (a server of the
// city's own, a short name, allies, residency programmes) is not shown.
//
// Addresses: /embassy/<city>/<section>/<item>. Older ones still open: visas and links go to 全部邀请, settings and allies to
// 服务与密钥 (settings/keys scrolls to the keys), gate/<join> to the one-by-one review; the events section's old pages
// (events, listed, returned, places) go to 策展.
//
// The page leaves two places: embassy.today, where other apps put a line into the overview's 待处理, and embassy.apps,
// where the workshop lists the city's apps (model.ts EmbassyPlaces).
//
// Every component here is given props and nothing else: the model's snapshot as the hook useEmbassy, names, whether the
// browser is online, the standard kit (useCity, useApps, go, toast), the actions, and `t` for 大使馆's words.

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, PageSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EmbassyCity } from "../model.ts";
import { Charter, Coords, Foundations, Motions } from "./council.tsx";
import type { Desk, EmbassyProps, T } from "./face.ts";
import { InviterHome } from "./inviter.tsx";
import { isSteward } from "./lib/polis.ts";
import { Card, CityMark, Head, Ico, type IconName } from "./parts.tsx";
import { type Open, roleOf, Sheets } from "./sheets.tsx";
import { Grants, Invites, Log, myMotions, People, Pipeline, Profile, Review, Today } from "./work.tsx";
import "@pol/ui-kit/kiln.css";
import "./embassy.css";

interface Section {
  readonly key: string;
  readonly icon: IconName;
  readonly label: string;
  /** One of the few at the foot of a phone's screen, after which 全部 lists them all. */
  readonly tab?: boolean;
}
interface Group {
  readonly title?: string;
  readonly items: readonly Section[];
}

/* pol: the workbench's groups */
const GROUPS = (t: T): readonly Group[] => [
  { items: [{ key: "", icon: "today", label: t("概览", { $ctx: "大使馆的一区：要处理的事，一件一行" }), tab: true }] },
  {
    title: t("人", { $ctx: "大使馆导航的分组：入城、居民、职务" }),
    items: [
      { key: "gate", icon: "gate", label: t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" }), tab: true },
      { key: "people", icon: "people", label: t("居民"), tab: true },
      { key: "grants", icon: "badge", label: t("授权", { $ctx: "控制台的一区：任命、卸任邀请人和策展人" }) },
      { key: "coords", icon: "seal", label: t("协调者") },
      { key: "council", icon: "motion", label: t("议案", { $ctx: "议事的一区：还在等票的任免、下架" }) },
    ],
  },
  {
    title: t("城", { $ctx: "大使馆导航的分组：城的资料、城规" }),
    items: [
      { key: "profile", icon: "flag", label: t("城的资料") },
      { key: "apps", icon: "app", label: t("本城的应用", { $ctx: "大使馆的一区：本城给每个人装上哪些应用、下架了哪些" }) },
      { key: "charter", icon: "charter", label: t("城规") },
    ],
  },
  {
    title: t("主机", { $ctx: "大使馆导航的分组：本城主机上的服务和密钥" }),
    items: [{ key: "foundations", icon: "key", label: t("服务与密钥", { $ctx: "大使馆的一区：本城主机上的 AI、转写服务和它们的密钥" }) }],
  },
  {
    title: t("记录", { $ctx: "大使馆导航的分组：城志" }),
    items: [{ key: "log", icon: "log", label: t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" }) }],
  },
];
const INVITER = (t: T): readonly Section[] => [
  { key: "", icon: "link", label: t("邀请"), tab: true },
  { key: "charter", icon: "charter", label: t("城规"), tab: true },
];
/* What used to be 议事 (and the addresses of its old settings and allies) */
const SIDE = new Set(["council", "coords", "foundations", "charter", "settings", "allies"]);
const ALL = "all";
/* The pages of 入城: the way in, the one-by-one review, every invitation (and the older visas and links) */
const GATE = new Set(["gate", "review", "invites", "visas", "links"]);
/* The pages of the events section there was: opened, they go to the same page in 策展, where they are now */
const EVT: Readonly<Record<string, string>> = { events: "inbox", listed: "calendar", returned: "returned", places: "places" };

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function EmbassyPage(props: EmbassyProps): ReactNode {
  const { useEmbassy, useNames, useCity, useApps, sub, t, go, toast, renderSlot, renderFactorySlot } = props;
  const settled = useEmbassy((s) => s.settled);
  const city = useEmbassy((s) => s.city);
  const runs = useEmbassy((s) => s.runs);
  const me = useEmbassy((s) => s.me);
  const state = useEmbassy((s) => s);
  const names = useNames((n) => n);
  const here = useCity((x) => x.did);
  const closed = useCity((x) => x.closed !== undefined);
  /* The city the city service says the person runs: while the two disagree, the page does not say there is no city */
  const theirs = useCity((x) => (x.roles.includes("coordinator") || (x.roles.includes("inviter") && x.resident) ? x.did : ""));
  // The app's name as the city calls it, as on its tile.
  const title = useApps((apps) => apps.find((a) => a.name === "embassy")?.title ?? t("大使馆"));
  const plain = <PageBar title={title} picture={<Picture art="acropolis" />} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "acropolis" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  const [cid = "", section = "", item = ""] = (sub || "").split("/");
  const all: readonly EmbassyCity[] = runs && city ? [city] : [];
  const c = all.find((x) => x.id === cid) ?? (!cid ? (all.find((x) => x.id === here) ?? all[0]) : undefined) ?? null;
  const differ = !c && (cid ? theirs === cid : theirs !== "");
  const wait = !c && (differ || !settled);
  const [sheet, setSheet] = useState<Open | null>(null);
  const close = useCallback(() => setSheet(null), []);
  /* The events section's old pages go to the same page in 策展 */
  useEffect(() => {
    const to = EVT[section];
    if (cid && to) go(`/curate/${cid}/${to}${item ? `/${item}` : ""}`);
  }, [cid, section, item, go]);
  /* The address names a city that, once read, the person does not run: back to the embassy's first page */
  useEffect(() => {
    if (cid && !c && !wait) go("/embassy");
  }, [cid, c, wait, go]);
  const scroller = useRef<HTMLElement>(null);
  const scrolled = useRef(new Set<() => void>());
  const onScroll = useCallback((listener: () => void) => {
    scrolled.current.add(listener);
    return () => void scrolled.current.delete(listener);
  }, []);
  const scrolling = useMemo(() => ({ ref: scroller, onScroll }), [onScroll]);
  const cityId = c?.id;
  // Back to the top when the city or the section changes.
  useLayoutEffect(() => {
    void cityId;
    void section;
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [cityId, section]);

  if (!c) return <NoCity t={t} wait={wait} title={title} bar={bar} line={line} go={go} />;
  const steward = isSteward(c, me);
  const base = `/embassy/${c.id}`;
  const href = (k: string): string => (k ? `${base}/${k}` : base);
  const run = (fn: () => unknown) => async (): Promise<void> => {
    try {
      await fn();
    } catch (x) {
      toast(said(x), true);
    }
  };
  const desk: Desk = { props, c, me, base, names, t, steward, closed, run, open: setSheet, sheet: sheet !== null, scroller: scrolling };
  const side = steward && SIDE.has(section);
  const mine = steward ? myMotions(c, me).length : 0;
  const badgeOf = (k: string): number => (k === "gate" ? c.pending.length : k === "council" ? mine : 0);
  let groups: readonly Group[];
  let nav: string;
  let body: ReactNode;
  if (!steward) {
    groups = [{ items: INVITER(t) }];
    nav = section === "charter" ? "charter" : "";
    body = nav === "charter" ? <Charter c={c} t={t} /> : <InviterHome desk={desk} />;
  } else if (section === ALL) {
    groups = GROUPS(t);
    nav = ALL;
    body = <AllSections groups={groups} href={href} badge={badgeOf} people={c.members.size} />;
  } else if (side) {
    groups = GROUPS(t);
    nav = section === "settings" || section === "allies" ? "foundations" : section;
    body =
      nav === "council" ? (
        <Motions desk={desk} />
      ) : nav === "coords" ? (
        <Coords desk={desk} />
      ) : nav === "charter" ? (
        <Charter c={c} t={t} />
      ) : (
        <Foundations desk={desk} keyed={item === "keys"} />
      );
  } else {
    groups = GROUPS(t);
    nav = GATE.has(section) ? "gate" : groups.some((g) => g.items.some((s) => s.key === section)) ? section : "";
    body =
      section === "review" || (section === "gate" && item) ? (
        <Review desk={desk} item={item} />
      ) : section === "gate" ? (
        <Pipeline desk={desk} />
      ) : section === "invites" || section === "visas" || section === "links" ? (
        <Invites desk={desk} />
      ) : nav === "apps" ? (
        <CityAppsPage t={t} renderSlot={renderSlot} />
      ) : nav === "people" ? (
        <People desk={desk} item={item} />
      ) : nav === "grants" ? (
        <Grants desk={desk} />
      ) : nav === "profile" ? (
        <Profile desk={desk} />
      ) : nav === "log" ? (
        <Log desk={desk} />
      ) : (
        <Today desk={desk} />
      );
  }
  const cur = (k: string): "page" | undefined => (nav === k ? "page" : undefined);
  const tabs = groups.flatMap((g) => g.items).filter((s) => s.tab);
  const fromAll = steward && nav !== ALL && nav !== "" && !tabs.some((s) => s.key === nav);
  return (
    <div className="frame em-frame">
      {bar}
      {line}
      <div className="em">
        <aside className="em-rail">
          <div className="em-standing">
            <CityMark c={c} size={34} />
            <span className="grow">
              <b>{c.name}</b>
              <span>{roleOf(t, c, me)}</span>
            </span>
          </div>
          <nav className="em-nav" aria-label={title}>
            {groups.map((g) => (
              <div key={g.title || g.items[0]?.key || ""} className="em-group">
                {g.title ? <p className="em-group-t">{g.title}</p> : null}
                {g.items.map((s) => (
                  <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
                    <Ico name={s.icon} />
                    <span className="grow">{s.label}</span>
                    {badgeOf(s.key) ? (
                      <i className="em-badge">{badgeOf(s.key)}</i>
                    ) : s.key === "people" ? (
                      <span className="em-cnt">{fmt.number(c.members.size)}</span>
                    ) : null}
                  </a>
                ))}
              </div>
            ))}
          </nav>
        </aside>
        <main
          className="em-scroll"
          ref={scroller}
          onScroll={() => {
            for (const f of scrolled.current) f();
          }}
        >
          <div className="em-body">
            {fromAll ? (
              <a className="em-back em-allback" href={href(ALL)}>
                <Chevron />
                {t("全部", { $ctx: "大使馆手机底栏：列出全部分区" })}
              </a>
            ) : null}
            {body}
          </div>
        </main>
        <nav className="em-tabs" aria-label={title}>
          {tabs.map((s) => (
            <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
              <span className="em-ti">
                <Ico name={s.icon} size={24} />
                {badgeOf(s.key) ? <i className="em-badge">{badgeOf(s.key)}</i> : null}
              </span>
              <span className="em-tl">{s.label}</span>
            </a>
          ))}
          {steward ? (
            <a href={href(ALL)} className={nav === ALL || fromAll ? "on" : ""} aria-current={cur(ALL)}>
              <span className="em-ti">
                <Ico name="grid" size={24} />
                {tabs.some((s) => s.key === "council") || !mine ? null : <i className="em-badge">{mine}</i>}
              </span>
              <span className="em-tl">{t("全部", { $ctx: "大使馆手机底栏：列出全部分区" })}</span>
            </a>
          ) : null}
        </nav>
      </div>
      {/* A sheet that writes goes when the city closes (zumind 0184); an invitation's link may still be copied */}
      <Sheets
        sheet={closed && sheet?.kind !== "link" ? null : sheet}
        state={state}
        props={props}
        c={c}
        me={me}
        names={names}
        t={t}
        open={setSheet}
        close={close}
      />
    </div>
  );
}

/* No city the person runs: workbench skeleton while initial city records arrive; centered access card once settled */
function NoCity({
  t,
  wait,
  title,
  bar,
  line,
  go,
}: {
  readonly t: T;
  readonly wait: boolean;
  readonly title: string;
  readonly bar: ReactNode;
  readonly line: ReactNode;
  readonly go: EmbassyProps["go"];
}): ReactNode {
  return (
    <div className="frame em-frame">
      {bar}
      {line}
      {wait ? (
        <PageSkeleton variant="workbench" label={title} />
      ) : (
        <div className="em-nocity">
          <EmptyState
            title={t("仅协调者和邀请人可访问")}
            action={
              <button type="button" className="em-b primary" onClick={() => go("/")}>
                {t("返回桌面")}
              </button>
            }
          />
        </div>
      )}
    </div>
  );
}

/* pol: 本城的应用 is the workshop's, in the place left here */
const APPS_OWNER = { sub: "apps" } as const;
function CityAppsPage({ t, renderSlot }: { readonly t: T; readonly renderSlot: EmbassyProps["renderSlot"] }): ReactNode {
  return (
    <>
      <Head title={t("本城的应用", { $ctx: "大使馆的一区：本城给每个人装上哪些应用、下架了哪些" })} />
      <div className="em-set">
        <div className="em-stack">
          <Card>{renderSlot("embassy.apps", APPS_OWNER)}</Card>
        </div>
      </div>
    </>
  );
}

/* pol: on a phone, every section in its group, as the wide screen's left column lists them */
function AllSections({
  groups,
  href,
  badge,
  people,
}: {
  readonly groups: readonly Group[];
  readonly href: (k: string) => string;
  readonly badge: (k: string) => number;
  readonly people: number;
}): ReactNode {
  return (
    <div className="em-all">
      {groups.map((g) => (
        <section key={g.title || g.items[0]?.key || ""}>
          {g.title ? <h2 className="em-group-t">{g.title}</h2> : null}
          <ul className="em-rows">
            {g.items.map((s) => (
              <li key={s.key}>
                <a href={href(s.key)}>
                  <Ico name={s.icon} />
                  <span className="grow">
                    <b>{s.label}</b>
                  </span>
                  {badge(s.key) ? (
                    <i className="em-badge">{badge(s.key)}</i>
                  ) : s.key === "people" ? (
                    <span className="em-cnt">{fmt.number(people)}</span>
                  ) : null}
                  <Chevron />
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
