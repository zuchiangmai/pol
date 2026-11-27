// 设置, V0.2's 市政厅: on the left the name card and the list of sections, on
// the right the one opened; on a phone one at a time, by data-at and
// hall.css. The name card leads to 身份, and the place hall.section holds what
// others bring: 身份 from the shell, which holds the keys, and 服务 from
// packages/app-services, which stands where V0.2's 连接 stood. 城 (zumind
// 0157) lists the cities the page keeps, as the city's sheet does and in its
// order; a city's page turns its dot off, says how much of it this device
// holds, and leaves it (pressed twice; the passport signs it) or, for a city
// only visited, takes it off the list. 应用 leads to the workshop. 语言 and 数据
// are in their own files.
//
// Over both columns, the city's bar (ui-city's factory city.bar: the way
// back, the page's mark and name, and at its end the word that says how the
// way to the city stands) and the city's line under it (city.line), as
// on every page of the shell.
//
// Every component here is given props and nothing else: the model's source
// as useHall, the standard kit (useMe, useName, useApps), the actions, `t`
// for V0.2's hall and the words of the domains V0.2 said the rest in. The page
// is drawn in V0.2's box (.ui-root.v02), whose base styles it and the
// sections in hall.section are drawn with.

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { type HallCity, type HallSectionOwner, HOME, isSyncCandidate } from "../model.ts";
import { Apps } from "./apps.tsx";
import { Data } from "./data.tsx";
import type { HallProps, T } from "./kit.ts";
import { Lang } from "./lang.tsx";
import { SyncSheet } from "./sync-sheet.tsx";
import "@pol/ui-kit/kiln.css";
import "./hall.css";

type Words = HallProps["words"];

/* 分区：图标是一块有颜色的小方砖，像手机设置里那样一眼分得开 */
const GLYPH: Readonly<Record<string, ReactNode>> = {
  cities: <path d="M4 20V9.5l5-3V20M9 20V4l6 3.5V20M15 20v-8.5l5 2V20M3 20h18" />,
  data: (
    <>
      <path d="M5 6.5c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5-7-1.1-7-2.5Z" />
      <path d="M5 6.5v11c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-11M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
    </>
  ),
  lang: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5M12 3.5C9.6 5.9 8.4 8.7 8.4 12s1.2 6.1 3.6 8.5" />
    </>
  ),
  apps: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
    </>
  ),
};

type Section = readonly [key: string, name: string, colour: string];

/* 语言、数据在 hall.section 带来的「服务」之前，应用在它之后（V0.2：语言、数据、连接、应用） */
const before = (t: T, words: Words): readonly Section[] => [
  ["cities", words.os("城"), "#3E7B3B"],
  ["lang", t("语言"), "#7B4FA3"],
  ["data", t("数据"), "#2E6FA6"],
];
const after = (t: T): readonly Section[] => [["apps", t("应用"), "#C8643C"]];
const namesOf = (t: T, words: Words): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [["me", t("身份")], ["services", words["pol-services"]("服务")], ...before(t, words), ...after(t)].map(([k, n]) => [k, n]),
  );

function Glyph({ k, c }: { readonly k: string; readonly c: string }): ReactNode {
  return (
    <i className="hl-ico" style={{ "--k": c } as CSSProperties}>
      {/* biome-ignore lint/a11y/noSvgWithoutTitle: a picture beside the section's name, which the link says; the kept screens hold it as V0.2 drew it */}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        {GLYPH[k]}
      </svg>
    </i>
  );
}

/* 放进 hall.section 的东西拿到的 owner：同一个对象，重画时不让它白白跟着变 */
function useOwners(): (key: string, make: () => HallSectionOwner) => HallSectionOwner {
  const cache = useRef(new Map<string, HallSectionOwner>());
  return (key, make) => {
    const held = cache.current.get(key);
    if (held) return held;
    const made = make();
    cache.current.set(key, made);
    return made;
  };
}

/** 设置's mark in the bar: a gear, as a phone's settings are, on the city's blue. */
const MARK = { icon: "i-gear", color: "blue" } as const;

export function HallPage(props: HallProps): ReactNode {
  const { sub, renderSlot, renderFactorySlot, go, t, words } = props;
  const names = namesOf(t, words);
  const [first = "", ...rest] = (sub || "").split("/");
  const at = names[first] ? first : "";
  const shown = at || "me";
  const inner = rest.join("/");
  const owners = useOwners();

  /* 换分区不重挂，滚动自己回顶 */
  const frame = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  // Back to the top each time the section changes, and the pane's each time the page in it does.
  useLayoutEffect(() => {
    void at;
    if (frame.current) frame.current.scrollTop = 0;
  }, [at]);
  useLayoutEffect(() => {
    void shown;
    void inner;
    if (main.current) main.current.scrollTop = 0;
  }, [shown, inner]);

  const meOwner = owners(`me:${shown === "me" ? inner : ""}`, () => ({
    section: "me",
    place: "pane",
    sub: shown === "me" ? inner : "",
    home: HOME,
  }));
  const navOwner = owners(`nav:${shown}`, () => ({ section: shown, place: "nav", home: HOME }));
  const paneOwner = owners(`pane:${shown}:${inner}`, () => ({ section: shown, place: "pane", sub: inner, home: HOME }));
  const body =
    shown === "lang" ? (
      <Lang {...props} inner={inner} />
    ) : shown === "data" ? (
      <Data {...props} />
    ) : shown === "apps" ? (
      <Apps {...props} inner={inner} />
    ) : shown === "cities" ? (
      <Cities {...props} inner={inner} />
    ) : shown === "services" ? (
      renderSlot("hall.section", paneOwner)
    ) : null;
  const title = words.kiln("设置");
  // With no city's row on the page, the bar of the parts library, with the way back to the desktop.
  const plain = (
    <PageBar
      title={title}
      picture={
        <span className="dot app" style={{ "--c": "#2e6fa6", "--l": "#eaf3fb" } as CSSProperties}>
          <Icon name={MARK.icon} />
        </span>
      }
      back={{ label: t("返回桌面"), go: () => go("/") }}
    />
  );
  return (
    <div className="ui-root">
      <div className="frame hl-frame" ref={frame}>
        {renderFactorySlot("city.bar", { title, picture: { app: MARK } }, { fallback: plain })}
        {renderFactorySlot("city.line", {})}
        <div className="hl" data-at={at}>
          <aside className="hl-side">
            <Nav {...props} shown={shown} navOwner={navOwner} />
          </aside>
          <main className="hl-main" ref={main}>
            {/* 分区里的一页（身份的恢复密钥）：返回到这个分区。分区本身由顶栏的返回回到列表 */}
            <header className={`hl-head${inner ? " deep" : ""}`}>
              <a className="home ghost" href={inner ? `${HOME}/${shown}` : HOME} aria-label={inner ? names[shown] : t("返回市政厅")}>
                <Chevron />
              </a>
              <h2>{names[shown]}</h2>
            </header>
            {/* 身份那一块一直挂着，只在不看它时藏起来：换分区不冲掉它 */}
            <section className={`hl-sec${shown === "me" ? " on" : ""}`}>{renderSlot("hall.section", meOwner)}</section>
            {body ? <section className="hl-sec on">{body}</section> : null}
          </main>
        </div>
      </div>
    </div>
  );
}

/* ---------- 左边：名片和分区列表，右边那一小格一眼看到值 ---------- */
function Nav({
  useHall,
  useLanguages,
  useMe,
  useName,
  useApps,
  renderSlot,
  t,
  words,
  shown,
  navOwner,
}: HallProps & {
  readonly shown: string;
  readonly navOwner: HallSectionOwner;
}): ReactNode {
  const did = useMe((m) => m.did) ?? "";
  const name = useName(did);
  const size = useHall((h) => h.data.records);
  const settled = useHall((h) => h.settled);
  const kept = useHall((h) => h.cities.length);
  const hallApps = useHall((h) => h.apps);
  const here = useLanguages((l) => l.here);
  const apps = useApps((a) => a.length);
  const appsAttention = hallApps.filter((a) => a.error !== undefined || a.waiting !== undefined).length;
  const appCount = hallApps.length || apps;
  /* pol: until the records are counted once the number is not known; nothing is said rather than 0 条 */
  const peek: Readonly<Record<string, string>> = {
    cities: kept ? t("{n} 座", { n: kept }) : "",
    lang: fmt.language(here, here),
    data: settled ? t("{n} 条", { n: size }) : "",
    apps: appsAttention > 0 ? words["pol-hall"]("{n} 项待处理", { n: appsAttention }) : t("{n} 个", { n: appCount }),
  };
  const item = ([k, n, c]: Section): ReactNode => (
    <a key={k} className={`hl-item${shown === k ? " on" : ""}`} href={`${HOME}/${k}`}>
      <Glyph k={k} c={c} />
      <span className="grow">{n}</span>
      <span className="hl-peek">{peek[k]}</span>
      <i className="hl-go">›</i>
    </a>
  );
  return (
    <nav className="hl-nav">
      <a className={`hl-me${shown === "me" ? " on" : ""}`} href={`${HOME}/me`}>
        <span>
          <Sigil value={did} size={48} />
        </span>
        <span className="grow">
          <b>{did ? name : ""}</b>
          <span>{t("找回方式、设备")}</span>
        </span>
        <i className="hl-go">›</i>
      </a>
      <div className="hl-group">
        {before(t, words).map(item)}
        {renderSlot("hall.section", navOwner)}
        {after(t).map(item)}
      </div>
    </nav>
  );
}

/* ---------- 城：这个网页记着的城（zumind 0157），和城的面板同一张列表、同一个顺序；点进去是那一座 ---------- */
const standingOf = (words: Words): Readonly<Record<NonNullable<HallCity["standing"]>, string>> => ({
  coordinator: words.os("协调者"),
  curator: words.os("策展人"),
  resident: words.os("居民"),
  waiting: words.os("待准入"),
  visitor: words.os("参观"),
});

/** The part of the address after /cities/, as written; as it is when it is not a well-formed escape. */
const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

function Cities(props: HallProps & { readonly inner: string }): ReactNode {
  const { useHall, useMe, words, inner, t } = props;
  const list = useHall((h) => h.cities);
  const syncCity = useHall((h) => h.syncCity);
  const me = useMe((m) => m.did);
  const one = inner ? list.find((c) => c.did === decoded(inner)) : undefined;
  if (one) return <City {...props} c={one} />;
  const unaffiliated = Boolean(me) && (syncCity === "" || !list.some(isSyncCandidate));
  return (
    <>
      {unaffiliated ? <p className="hl-note hl-cities-empty">{t("当前不属于任何城邦。")}</p> : null}
      {list.length > 0 ? (
        <ul className="plain set hl-rows hl-cities">
          {list.map((c) => (
            <li key={c.did}>
              <a className="hl-city" href={`${HOME}/cities/${encodeURIComponent(c.did)}`}>
                <span className="hl-sig">
                  <Sigil value={c.did} size={28} />
                </span>
                <span className="grow">{c.name}</span>
                {c.standing ? <span className="chip sm">{standingOf(words)[c.standing]}</span> : null}
                <i className="hl-go">›</i>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** The host of a city's site, as its link says it. */
const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/* One city: its dot, what this device holds of it, and leaving it (pressed twice) or taking it off the list. */
function City(props: HallProps & { readonly c: HallCity }): ReactNode {
  if (props.c.closed !== undefined) return <ClosedCity {...props} closed={props.c.closed} />;
  return <OpenCity {...props} />;
}

function OpenCity({ useHall, quiet, forgetCity, leave, setSyncCity, toast, t, words, c }: HallProps & { readonly c: HallCity }): ReactNode {
  const settled = useHall((h) => h.settled);
  const syncCity = useHall((h) => h.syncCity);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const lives = c.standing === "resident" || c.standing === "coordinator" || c.standing === "curator";
  const chooseSync = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await setSyncCity(c.did);
      toast(t("已改由 {city} 同步", { city: c.name }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const go = async (): Promise<void> => {
    if (!sure) {
      setSure(true);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await leave(c.did);
      setSure(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const again = c.lastCoordinator
    ? t("再点一次：离开{name}，这座城将没有协调者", { name: c.name })
    : t("再点一次：离开{name}", { name: c.name });
  return (
    <>
      <div className="hl-cityhead">
        <span>
          <Sigil value={c.did} size={48} />
        </span>
        <b>{c.name}</b>
        {c.about ? <span className="meta">{c.about}</span> : null}
        {c.host ? (
          <a className="link" href={c.host} target="_blank" rel="noopener">
            {hostOf(c.host)} ↗
          </a>
        ) : null}
      </div>
      <ul className="plain set hl-rows">
        <li>
          <span>{t("新动静提示")}</span>
          <button
            type="button"
            role="switch"
            className={`hl-switch${c.quiet ? "" : " on"}`}
            aria-checked={!c.quiet}
            aria-label={t("新动静提示")}
            disabled={c.shown}
            onClick={() => void quiet(c.did, !c.quiet)}
          >
            <i />
          </button>
        </li>
        <li>
          <span>{t("本机数据")}</span>
          <a className="link" href="/settings/log">
            {settled ? t("{n} 条", { n: c.records }) : "…"} ›
          </a>
        </li>
        {lives && syncCity !== undefined ? (
          <li>
            <span>{t("同步")}</span>
            {syncCity === c.did ? (
              <span className="meta">{t("正在使用")}</span>
            ) : (
              <button type="button" className="link" disabled={busy} onClick={() => void chooseSync()}>
                {t("用于同步")}
              </button>
            )}
          </li>
        ) : null}
      </ul>
      {lives ? (
        <ul className="plain set hl-rows">
          <li>
            <button type="button" className="link bad" disabled={busy} onClick={() => void go()}>
              {sure ? again : t("离开这座城…")}
            </button>
          </li>
        </ul>
      ) : !c.own && !c.shown && c.standing !== "waiting" ? (
        <ul className="plain set hl-rows">
          <li>
            <button type="button" className="link bad" onClick={() => void forgetCity(c.did)}>
              {words.os("从列表中移除 {name}", { name: c.name })}
            </button>
          </li>
        </ul>
      ) : null}
      {err ? <p className="say bad">{err}</p> : null}
    </>
  );
}

/*
 * A closed city (zumind 0184): four rows only. How the person stood there and for how long, what this device holds of
 * it, saving that as a file, and removing it from this device (pressed twice). No dot and no leaving: nothing is
 * written to a closed city.
 */
function ClosedCity({
  useHall,
  setSyncCity,
  exportCity,
  removeCity,
  toast,
  t,
  words,
  c,
  closed,
}: HallProps & { readonly c: HallCity; readonly closed: number }): ReactNode {
  const settled = useHall((h) => h.settled);
  const syncCity = useHall((h) => h.syncCity);
  const cities = useHall((h) => h.cities);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pickingSync, setPickingSync] = useState(false);
  const isActiveSync = syncCity === c.did;
  const canSwitchSync = isActiveSync && cities.some((other) => other.did !== c.did && isSyncCandidate(other));
  const standing = c.standing === "coordinator" || c.standing === "curator" ? c.standing : c.days !== undefined ? "resident" : c.standing;
  const stood = standing === undefined ? "" : standingOf(words)[standing];
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (): Promise<void> => {
    if (!sure) {
      setSure(true);
      return;
    }
    await run(() => removeCity(c.did));
    setSure(false);
  };
  return (
    <>
      <div className="hl-cityhead closed">
        <span>
          <Sigil value={c.did} size={48} />
        </span>
        <b>{c.name}</b>
        <span className="meta">{t("已于 {date}关闭", { date: fmt.date(closed) })}</span>
      </div>
      <ul className="plain set hl-rows">
        <li>
          <span>{t("你在这里")}</span>
          <span className="meta">{c.days === undefined ? stood : t("{standing} · 共 {n} 天", { standing: stood, n: c.days })}</span>
        </li>
        <li>
          <span>{t("本机数据")}</span>
          <a className="link" href="/settings/log">
            {settled ? t("{n} 条", { n: c.records }) : "…"} ›
          </a>
        </li>
        {canSwitchSync ? (
          <li>
            <span>{t("同步")}</span>
            <button type="button" className="link bad" disabled={busy} onClick={() => setPickingSync(true)}>
              {t("已关闭 · 更换")} ›
            </button>
          </li>
        ) : null}
        <li>
          <span>{t("导出这座城的数据")}</span>
          <button type="button" className="link" disabled={busy} onClick={() => void run(() => exportCity(c.did))}>
            {t("导出")} ›
          </button>
        </li>
      </ul>
      <ul className="plain set hl-rows hl-city-remove">
        <li>
          <button type="button" className="link bad" disabled={busy} onClick={() => void remove()}>
            {sure ? t("再点一次：从本机移除{name}", { name: c.name }) : t("从本机移除 {name}", { name: c.name })}
          </button>
        </li>
      </ul>
      <p className="hl-note">{t("这座城已关闭。移除后，本机上这座城的数据无法再取回。")}</p>
      {err ? <p className="say bad">{err}</p> : null}
      {canSwitchSync ? (
        <SyncSheet
          open={pickingSync}
          onOpenChange={setPickingSync}
          syncCity={syncCity}
          cities={cities}
          setSyncCity={setSyncCity}
          words={words}
          toast={toast}
          t={t}
        />
      ) : null}
    </>
  );
}
