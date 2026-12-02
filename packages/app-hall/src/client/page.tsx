import { fmt } from "@pol/ui/helpers";
import { Icon, PersonAvatar, Sigil } from "@pol/ui-kit/figures";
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

const MARK = { icon: "i-gear", color: "blue" } as const;

export function HallPage(props: HallProps): ReactNode {
  const { sub, renderSlot, renderFactorySlot, go, t, words } = props;
  const names = namesOf(t, words);
  const [first = "", ...rest] = (sub || "").split("/");
  const at = names[first] ? first : "";
  const shown = at || "me";
  const inner = rest.join("/");
  const owners = useOwners();

  const frame = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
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
  const innerParent = inner.includes("/") ? `${HOME}/${shown}/${inner.slice(0, inner.lastIndexOf("/"))}` : `${HOME}/${shown}`;
  const parentAddress = inner ? innerParent : "/settings";
  const plain = (
    <PageBar
      title={at !== "" ? (names[shown] ?? title) : title}
      picture={
        <span className="dot app" style={{ "--c": "#2e6fa6", "--l": "#eaf3fb" } as CSSProperties}>
          <Icon name={MARK.icon} />
        </span>
      }
      back={
        at !== ""
          ? { label: words.os("返回"), go: () => (props.up ? props.up(parentAddress) : go(parentAddress)) }
          : { label: t("返回桌面"), go: () => go("/") }
      }
    />
  );
  return (
    <div className="ui-root">
      <div className="frame hl-frame" ref={frame}>
        {renderFactorySlot(
          "city.bar",
          {
            title,
            picture: { app: MARK },
            ...(at !== ""
              ? {
                  subTitle: names[shown],
                  goBack: parentAddress,
                  ...(inner ? {} : { splitAt: 720 }),
                }
              : {}),
          },
          { fallback: plain },
        )}
        {renderFactorySlot("city.line", {})}
        <div className="hl" data-at={at}>
          <aside className="hl-side">
            <Nav {...props} shown={shown} replacePeer={at !== ""} navOwner={navOwner} />
          </aside>
          <main className="hl-main" ref={main}>
            <header className={`hl-head${inner ? " deep" : ""}`}>
              <h2>{names[shown]}</h2>
            </header>
            <section className={`hl-sec${shown === "me" ? " on" : ""}`}>{renderSlot("hall.section", meOwner)}</section>
            {body ? <section className="hl-sec on">{body}</section> : null}
          </main>
        </div>
      </div>
    </div>
  );
}

function Nav({
  useHall,
  useLanguages,
  useMe,
  useName,
  useAvatar,
  useFile,
  useApps,
  renderSlot,
  t,
  words,
  shown,
  replacePeer,
  navOwner,
}: HallProps & {
  readonly shown: string;
  readonly replacePeer: boolean;
  readonly navOwner: HallSectionOwner;
}): ReactNode {
  const did = useMe((m) => m.did) ?? "";
  const name = useName(did);
  const avatar = useAvatar(did, (a) => a);
  const size = useHall((h) => h.data.records);
  const settled = useHall((h) => h.settled);
  const kept = useHall((h) => h.cities.length);
  const hallApps = useHall((h) => h.apps);
  const here = useLanguages((l) => l.here);
  const apps = useApps((a) => a.length);
  const appsAttention = hallApps.filter((a) => a.error !== undefined || a.waiting !== undefined).length;
  const appCount = hallApps.length || apps;
  const peek: Readonly<Record<string, string>> = {
    cities: kept ? t("{n} 座", { n: kept }) : "",
    lang: fmt.language(here, here),
    data: settled ? t("{n} 条", { n: size }) : "",
    apps: appsAttention > 0 ? words["pol-hall"]("{n} 项待处理", { n: appsAttention }) : t("{n} 个", { n: appCount }),
  };
  const replaceAttr = replacePeer ? { "data-replace": "" } : {};
  const item = ([k, n, c]: Section): ReactNode => (
    <a key={k} className={`hl-item${shown === k ? " on" : ""}`} href={`${HOME}/${k}`} {...replaceAttr}>
      <Glyph k={k} c={c} />
      <span className="grow">{n}</span>
      <span className="hl-peek">{peek[k]}</span>
      <i className="hl-go">›</i>
    </a>
  );
  return (
    <nav className="hl-nav">
      <a className={`hl-me${shown === "me" ? " on" : ""}`} href={`${HOME}/me`} {...replaceAttr}>
        <span>
          <PersonAvatar did={did} avatar={did ? avatar : undefined} useFile={useFile} size={48} />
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

const standingOf = (words: Words): Readonly<Record<NonNullable<HallCity["standing"]>, string>> => ({
  coordinator: words.os("协调者"),
  curator: words.os("策展人"),
  resident: words.os("居民"),
  waiting: words.os("待准入"),
  visitor: words.os("参观"),
});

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
  const target = decoded(inner);
  const one = inner ? list.find((c) => c.did === target || c.handle === target) : undefined;
  if (one) return <City {...props} c={one} />;
  const unaffiliated = Boolean(me) && (syncCity === "" || !list.some(isSyncCandidate));
  return (
    <>
      {unaffiliated ? <p className="hl-note hl-cities-empty">{t("当前不属于任何城邦。")}</p> : null}
      {list.length > 0 ? (
        <ul className="plain set hl-rows hl-cities">
          {list.map((c) => (
            <li key={c.did}>
              <a className="hl-city" href={`${HOME}/cities/${c.handle ?? encodeURIComponent(c.did)}`}>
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

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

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
