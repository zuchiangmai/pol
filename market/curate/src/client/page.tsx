import { fmt } from "@pol/ui/helpers";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ApplicationsView, FeedbackView } from "./forms.tsx";
import { Ico, type IconName, Mark } from "./icons.tsx";
import { binned, type CurateProps, cityEvents, type Kit, reviewed, type T } from "./kit.ts";
import { Calendar, Inbox, Trash } from "./lists.tsx";
import { Log, Places } from "./more.tsx";
import { Head } from "./parts.tsx";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./curate.css";

interface SectionItem {
  readonly key: string;
  readonly icon: IconName;
  readonly label: string;
  readonly tab?: boolean;
}

const SECTIONS = (t: T): readonly SectionItem[] => [
  {
    key: "inbox",
    icon: "inbox",
    label: t("To Review", { $ctx: "Curation section: events submitted to the city for review, not yet approved" }),
    tab: true,
  },
  { key: "calendar", icon: "calendar", label: t("Calendar", { $ctx: "Curation section: events in the city calendar" }), tab: true },
  { key: "places", icon: "pin", label: t("Places", { $ctx: "Curation section: this city's frequent places" }), tab: true },
  { key: "hosts", icon: "users", label: t("Hosts") },
  { key: "feedback", icon: "star", label: t("Feedback") },
  { key: "log", icon: "log", label: t("Records", { $ctx: "Curation section: records signed with curation authority" }) },
  {
    key: "trash",
    icon: "trash",
    label: t("Deleted", { $ctx: "Curation section: deleted events, no longer shown in any app, can be restored" }),
  },
];
const MORE = "more";

export function CuratePage(props: CurateProps): ReactNode {
  const { useCurate, useForms, useNames, useClock, useCity, useApps, useFile, go, toast, renderSlot, renderFactorySlot, sub, t } = props;
  const loaded = useCurate((s) => s.loaded);
  const forms = useForms((s) => s);
  const c = useCurate(reviewed);
  const office = useCurate((s) => s.office);
  const me = useCurate((s) => s.me);
  const world = useCurate((s) => s.world);
  const log = useCurate((s) => s.log);
  const nameOf = useNames((n) => n);
  const now = useClock((n) => n);
  const ready = useCity((x) => x.loaded);
  const cityDid = useCity((x) => x.did);
  const cityName = useCity((x) => x.name);
  const closed = useCity((x) => x.closed !== undefined);
  const theirs = useCity((x) => (x.roles.includes("coordinator") || x.roles.includes("curator") ? x.did : ""));
  const title = useApps((apps) => apps.find((a) => a.name === "curate")?.title ?? t("Curate"));
  const line = renderFactorySlot("city.line", {});
  const [sheet, setSheet] = useState<SheetSpec | null>(null);
  const owners = useRef(new Map<string, object>());
  const scroller = useRef<HTMLElement>(null);
  const parts = (sub || "").split("/");
  const first = parts[0] ?? "";
  const isCity = first.startsWith("did:") || /^[0-9a-f]{16,64}$/.test(first);
  const cid = isCity ? first : "";
  const section0 = (isCity ? parts[1] : parts[0]) ?? "";
  const item = (isCity ? parts[2] : parts[1]) ?? "";
  const differ = !c && (cid ? theirs === cid : theirs !== "");
  const opening = !ready || !loaded || differ;
  const evs = useMemo(() => cityEvents(world), [world]);
  const bin = useMemo(() => binned(world), [world]);
  useEffect(() => {
    if (cid && c && cid === c.id) {
      if (typeof location !== "undefined" && (location.pathname.includes(cid) || location.pathname.includes(encodeURIComponent(cid)))) {
        go(`/curate${section0 ? `/${section0}` : ""}${item ? `/${item}` : ""}`, { replace: true });
      }
      return;
    }
    if (cid && c && cid !== c.id) go("/curate", { replace: true });
    else if (cid && !c && !opening) go("/curate", { replace: true });
  }, [cid, c, opening, section0, item, go]);
  useEffect(() => {
    void c?.id;
    void section0;
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [c?.id, section0]);

  if (!c) {
    const rootPlain = <PageBar title={title} picture={<Picture art="pinakotheke" />} back={{ label: t("Home"), go: () => go("/") }} />;
    const rootBar = renderFactorySlot("city.bar", { title, picture: { art: "pinakotheke" } }, { fallback: rootPlain });
    const shellSections = SECTIONS(t).filter((s) => s.key !== "trash");
    const shellTabs = shellSections.filter((s) => s.tab);
    const shellRest = shellSections.filter((s) => !s.tab);
    const shellNav = section0 === "applications" ? "hosts" : section0 || "inbox";
    const shellSectionLabel =
      shellNav === "sola"
        ? "Social Layer"
        : shellNav === MORE
          ? t("More", { $ctx: "Curation mobile bottom bar: list more sections" })
          : (shellSections.find((s) => s.key === shellNav)?.label ?? title);
    return (
      <div className="frame cu-frame">
        {rootBar}
        {line}
        {opening ? (
          <div className="cu">
            <aside className="cu-rail">
              <div className="cu-standing">
                <Mark id={cityDid || "curate"} size={34} />
                <span className="grow">
                  <b>{cityName || title}</b>
                  <span>{title}</span>
                </span>
              </div>
              <nav className="cu-nav" aria-label={title}>
                <div className="cu-group">
                  {shellTabs.map((s) => (
                    <a key={s.key} href={`/curate/${s.key}`} className={shellNav === s.key ? "on" : ""}>
                      <Ico name={s.icon} />
                      <span className="grow">{s.label}</span>
                    </a>
                  ))}
                </div>
                <div className="cu-group">
                  {shellRest.map((s) => (
                    <a key={s.key} href={`/curate/${s.key}`} className={shellNav === s.key ? "on" : ""}>
                      <Ico name={s.icon} />
                      <span className="grow">{s.label}</span>
                    </a>
                  ))}
                </div>
              </nav>
            </aside>
            <main className="cu-scroll">
              <div className="cu-body">
                <Head title={shellSectionLabel} />
                <SectionSkeleton variant="rows" rows={5} label={shellSectionLabel} />
              </div>
            </main>
            <nav className="cu-tabs" aria-label={title}>
              {shellTabs.map((s) => (
                <a key={s.key} href={`/curate/${s.key}`} className={shellNav === s.key ? "on" : ""}>
                  <span className="cu-ti">
                    <Ico name={s.icon} size={24} />
                  </span>
                  <span className="cu-tl">{s.label}</span>
                </a>
              ))}
              <a href={`/curate/${MORE}`} className={shellNav === MORE ? "on" : ""}>
                <span className="cu-ti">
                  <Ico name="grid" size={24} />
                </span>
                <span className="cu-tl">{t("More", { $ctx: "Curation mobile bottom bar: list more sections" })}</span>
              </a>
            </nav>
          </div>
        ) : (
          <div className="cu-nocity">
            <EmptyState
              title={t("Only coordinators and curators can open this.")}
              action={
                <button type="button" className="cu-b primary" onClick={() => go("/")}>
                  {t("Home")}
                </button>
              }
            />
          </div>
        )}
      </div>
    );
  }

  const wait = evs.filter((e) => e.review === "wait");
  const pendingApps = forms.applications.filter((a) => a.status === "wait").length;
  const rawSection = section0 === "applications" ? "hosts" : section0;
  const section = rawSection || (wait.length ? "inbox" : pendingApps ? "hosts" : "calendar");
  const base = "/curate";
  const nav = section === "returned" || section === "passed" ? "inbox" : section;
  const badge = (key: string): number => (key === "inbox" ? wait.length : key === "hosts" ? pendingApps : 0);
  const owner = <O extends object>(key: string, make: () => O): O => {
    let held = owners.current.get(key);
    if (!held) {
      held = make();
      owners.current.set(key, held);
    }
    return held as O;
  };
  const run = (fn: () => unknown) => async (): Promise<void> => {
    try {
      await fn();
    } catch (x) {
      toast((x as Error).message, true);
    }
  };
  const k: Kit = {
    t,
    me,
    c,
    closed,
    base,
    evs,
    forms,
    now,
    nameOf,
    useFile,
    useStore: props.useStore,
    ui: props.actions,
    go,
    ...(props.up ? { up: props.up } : {}),
    toast,
    renderSlot,
    a: props,
    open: setSheet,
    run,
    owner,
  };
  const role = office === "coordinator" ? t("Coordinator") : t("Curator");
  const navOwner = owner(`nav:${c.id}:${nav}`, () => ({ sub: nav, place: "nav" as const, city: c.id, base }));
  const paneOwner = owner(`pane:${c.id}:${nav}:${item}`, () => ({ sub: nav, place: "pane" as const, city: c.id, base, item }));
  const sections = SECTIONS(t).filter((s) => s.key !== "trash" || bin.length || nav === "trash");
  const tabs = sections.filter((s) => s.tab);
  const rest = sections.filter((s) => !s.tab);
  const countOf = (key: string): number =>
    key === "hosts"
      ? forms.applications.length
      : key === "feedback"
        ? forms.feedback.length
        : key === "trash" && nav !== "trash"
          ? bin.length
          : 0;
  const fromMore = nav !== MORE && !tabs.some((s) => s.key === nav);
  const isItemOpen = item !== "" && nav !== "sola" && nav !== MORE;
  const sectionLabel = nav === "sola" ? "Social Layer" : (sections.find((s) => s.key === nav)?.label ?? title);
  const subBack = isItemOpen ? `${base}/${section}` : fromMore ? `${base}/${MORE}` : undefined;
  const subSplitAt = isItemOpen ? 1060 : fromMore ? 720 : undefined;
  const plain = (
    <PageBar
      title={subBack ? sectionLabel : title}
      picture={<Picture art="pinakotheke" />}
      back={
        subBack ? { label: t("Back"), go: () => (props.up ? props.up(subBack) : go(subBack)) } : { label: t("Home"), go: () => go("/") }
      }
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      picture: { art: "pinakotheke" },
      ...(subBack ? { goBack: subBack, subTitle: sectionLabel, ...(subSplitAt ? { splitAt: subSplitAt } : {}) } : {}),
    },
    { fallback: plain },
  );
  const body =
    nav === "inbox" ? (
      <Inbox k={k} item={item} section={section} />
    ) : nav === "calendar" ? (
      <Calendar k={k} item={item} />
    ) : nav === "places" ? (
      <Places k={k} />
    ) : nav === "hosts" ? (
      <ApplicationsView k={k} item={item} />
    ) : nav === "feedback" ? (
      <FeedbackView k={k} item={item} />
    ) : nav === "log" ? (
      <Log k={k} log={log} />
    ) : nav === "trash" ? (
      <Trash k={k} item={item} bin={bin} />
    ) : nav === MORE ? (
      <MoreSections t={t} sections={rest} badge={badge} countOf={countOf} base={base} navOwner={navOwner} renderSlot={renderSlot} />
    ) : (
      renderSlot("curate.section", paneOwner)
    );
  const cur = (key: string): "page" | undefined => (nav === key ? "page" : undefined);
  const replacePeer = section0 !== "" ? { "data-replace": "" } : {};
  const navRow = (s: SectionItem): ReactNode => (
    <a key={s.key} href={`${base}/${s.key}`} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)} {...replacePeer}>
      <Ico name={s.icon} />
      <span className="grow">{s.label}</span>
      {badge(s.key) ? (
        <i className="cu-badge">{badge(s.key)}</i>
      ) : countOf(s.key) ? (
        <span className="cu-cnt">{fmt.number(countOf(s.key))}</span>
      ) : null}
    </a>
  );
  return (
    <div className="frame cu-frame">
      {bar}
      {line}
      <div className="cu">
        <aside className="cu-rail">
          <div className="cu-standing">
            <Mark id={c.id} size={34} />
            <span className="grow">
              <b>{c.name}</b>
              <span>{role}</span>
            </span>
          </div>
          <nav className="cu-nav" aria-label={title}>
            <div className="cu-group">{tabs.map(navRow)}</div>
            <div className="cu-group">
              {rest.map(navRow)}
              {renderSlot("curate.section", navOwner)}
            </div>
          </nav>
        </aside>
        <main className="cu-scroll" ref={scroller}>
          <div className="cu-body">
            {wait.length && nav !== "inbox" ? (
              <a className="cu-banner" href={`${base}/inbox`}>
                <Ico name="inbox" size={19} />
                <span className="grow">
                  {t("{n, plural, one {# event is} other {# events are}} waiting for your review", { n: wait.length })}
                </span>
                <Ico name="go" size={18} />
              </a>
            ) : null}
            {body}
          </div>
        </main>
        <nav className="cu-tabs" aria-label={title}>
          {tabs.map((s) => (
            <a key={s.key} href={`${base}/${s.key}`} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)} {...replacePeer}>
              <span className="cu-ti">
                <Ico name={s.icon} size={24} />
                {badge(s.key) ? <i className="cu-badge">{badge(s.key)}</i> : null}
              </span>
              <span className="cu-tl">{s.label}</span>
            </a>
          ))}
          <a href={`${base}/${MORE}`} className={nav === MORE || fromMore ? "on" : ""} aria-current={cur(MORE)} {...replacePeer}>
            <span className="cu-ti">
              <Ico name="grid" size={24} />
            </span>
            <span className="cu-tl">{t("More", { $ctx: "Curation mobile bottom bar: list more sections" })}</span>
          </a>
        </nav>
      </div>
      <Sheets k={k} spec={sheet} close={() => setSheet(null)} />
    </div>
  );
}

function MoreSections({
  t,
  sections,
  badge,
  countOf,
  base,
  navOwner,
  renderSlot,
}: {
  readonly t: T;
  readonly sections: readonly SectionItem[];
  readonly badge: (key: string) => number;
  readonly countOf: (key: string) => number;
  readonly base: string;
  readonly navOwner: { readonly sub: string; readonly place: "nav"; readonly city: string; readonly base: string };
  readonly renderSlot: CurateProps["renderSlot"];
}): ReactNode {
  return (
    <>
      <Head title={t("More", { $ctx: "Curation mobile bottom bar: list more sections" })} />
      <div className="cu-card cu-flush cu-more">
        <div className="cu-more-list">
          {sections.map((s) => (
            <a key={s.key} href={`${base}/${s.key}`}>
              <Ico name={s.icon} />
              <span className="grow">{s.label}</span>
              {badge(s.key) ? (
                <i className="cu-badge">{badge(s.key)}</i>
              ) : countOf(s.key) ? (
                <span className="cu-cnt">{fmt.number(countOf(s.key))}</span>
              ) : null}
              <Ico name="go" size={16} />
            </a>
          ))}
          {renderSlot("curate.section", navOwner)}
        </div>
      </div>
    </>
  );
}
