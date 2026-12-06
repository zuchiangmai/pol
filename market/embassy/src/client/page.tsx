import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EmbassyCity } from "../model.ts";
import { CapabilitiesPage, ChannelsPage, ProvidersPage } from "./config-hub.tsx";
import { Charter, Coords, Motions } from "./council.tsx";
import type { Desk, EmbassyProps, T } from "./face.ts";
import { InviterHome } from "./inviter.tsx";
import { isSteward } from "./lib/polis.ts";
import { Card, CityMark, Head, Ico, type IconName, SOCIAL_NAMES } from "./parts.tsx";
import { QuotaPage } from "./quota.tsx";
import { type Open, roleOf, Sheets } from "./sheets.tsx";
import { SocialPage } from "./social.tsx";
import { Grants, Invites, Log, myMotions, People, Pipeline, Profile, Review, Today } from "./work.tsx";
import "@pol/ui-kit/kiln.css";
import "./embassy.css";

interface Section {
  readonly key: string;
  readonly icon: IconName;
  readonly label: string;
  readonly tab?: boolean;
}
interface Group {
  readonly title?: string;
  readonly items: readonly Section[];
}

const GROUPS = (t: T): readonly Group[] => [
  { items: [{ key: "", icon: "today", label: t("Overview", { $ctx: "Embassy section: matters to handle, one per row" }), tab: true }] },
  {
    title: t("People", { $ctx: "Embassy navigation group: joining, residents, roles" }),
    items: [
      {
        key: "gate",
        icon: "gate",
        label: t("Joining", { $ctx: "Console section: applications, pending visas, invitation links" }),
        tab: true,
      },
      { key: "people", icon: "people", label: t("Residents"), tab: true },
      { key: "roles", icon: "badge", label: t("Role Groups", { $ctx: "Embassy section: special roles and composable groups of people" }) },
      {
        key: "grants",
        icon: "badge",
        label: t("Appointments", { $ctx: "Console section: appointing and stepping down inviters and curators" }),
      },
      { key: "coords", icon: "seal", label: t("Coordinator") },
      {
        key: "council",
        icon: "motion",
        label: t("Motions", { $ctx: "Deliberation section: appointments and removals still waiting for votes" }),
      },
    ],
  },
  {
    title: t("City", { $ctx: "Embassy navigation group: city profile and city rules" }),
    items: [
      { key: "profile", icon: "flag", label: t("City Profile") },
      {
        key: "apps",
        icon: "app",
        label: t("City Apps", { $ctx: "Embassy section: which apps this city installs for everyone and which are taken down" }),
      },
      { key: "charter", icon: "charter", label: t("Charter") },
    ],
  },
  {
    title: t("Outward", { $ctx: "Embassy navigation group: the city's social accounts on outside platforms" }),
    items: [
      {
        key: "social",
        icon: "globe",
        label: t("Social Accounts", {
          $ctx: "Embassy section: which entity the city's social accounts belong to and who may post as that entity",
        }),
      },
    ],
  },
  {
    title: t("Configuration", {
      $ctx: "Embassy navigation group: this city's capability switches, multi-model routing, third-party provider credentials, and external channels",
    }),
    items: [
      {
        key: "capabilities",
        icon: "sliders",
        label: t("Capabilities & Routing", { $ctx: "Embassy settings: capability switches and multi-model routing policy" }),
      },
      {
        key: "providers",
        icon: "key",
        label: t("Third-Party Providers", {
          $ctx: "Embassy settings: third-party provider credentials and custom endpoints, managed by category",
        }),
      },
      {
        key: "quota",
        icon: "gauge",
        label: t("Quota", { $ctx: "Embassy settings: how much of each city service each person may use, and what it cost" }),
      },
      { key: "channels", icon: "link", label: t("External Channels", { $ctx: "Embassy settings: channels for syncing outside events" }) },
    ],
  },
  {
    title: t("Records", { $ctx: "Embassy navigation group: the city log" }),
    items: [{ key: "log", icon: "log", label: t("City Log", { $ctx: "Console section: signed actions in this city, ordered by time" }) }],
  },
];
const INVITER = (t: T): readonly Section[] => [
  { key: "", icon: "link", label: t("Invite"), tab: true },
  { key: "charter", icon: "charter", label: t("Charter"), tab: true },
];
const SIDE = new Set([
  "council",
  "coords",
  "social",
  "capabilities",
  "providers",
  "quota",
  "channels",
  "foundations",
  "charter",
  "settings",
  "allies",
]);
const ALL = "all";
const GATE = new Set(["gate", "review", "invites", "visas", "links"]);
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
  const cityName = useCity((x) => x.name);
  const inviterOnly = useCity((x) => x.roles.includes("inviter") && !x.roles.includes("coordinator"));
  const cityHandle = useCity((x) => x.handle);
  const closed = useCity((x) => x.closed !== undefined);
  const theirs = useCity((x) => (x.roles.includes("coordinator") || (x.roles.includes("inviter") && x.resident) ? x.did : ""));
  const title = useApps((apps) => apps.find((a) => a.name === "embassy")?.title ?? t("Embassy"));
  const parts = (sub || "").split("/");
  const first = parts[0] ?? "";
  const isLegacyCity = first.startsWith("did:") || /^[0-9a-f]{16,64}$/.test(first);
  const cid = isLegacyCity ? first : "";
  const section = (isLegacyCity ? parts[1] : parts[0]) ?? "";
  const item = (isLegacyCity ? parts[2] : parts[1]) ?? "";
  const subItem = (isLegacyCity ? parts[3] : parts[2]) ?? "";
  const all: readonly EmbassyCity[] = runs && city ? [city] : [];
  const c = all.find((x) => x.id === cid) ?? (!cid ? (all.find((x) => x.id === here) ?? all[0]) : undefined) ?? null;
  const differ = !c && (cid ? theirs === cid : theirs !== "");
  const wait = !c && (differ || !settled);
  const [sheet, setSheet] = useState<Open | null>(null);
  const close = useCallback(() => setSheet(null), []);
  const socialReturn = props.useSocialReturn((r) => r);
  const { clearSocialReturn, refreshSocialAccounts } = props;
  useEffect(() => {
    if (!socialReturn) return;
    clearSocialReturn();
    void refreshSocialAccounts().catch(() => undefined);
    if (socialReturn.connected) {
      toast(t("Connected {name} account.", { name: SOCIAL_NAMES[socialReturn.connected] }));
      return;
    }
    if (socialReturn.reason) {
      const label = socialReturn.platform ? SOCIAL_NAMES[socialReturn.platform] : t("Social platform");
      const msg =
        socialReturn.reason === "denied"
          ? t("Canceled {name} authorization.", { name: label })
          : socialReturn.reason === "expired"
            ? t("{name} authorization expired. Connect again.", { name: label })
            : socialReturn.reason === "no_fb_page"
              ? t(
                  "No Facebook Page was selected. Meta only allows connecting Facebook Pages (not personal profiles); create a Page first and select it during sign-in.",
                )
              : socialReturn.reason === "no_ig_account"
                ? t(
                    "No Instagram professional account was selected. Switch to a Creator or Business account first and select it during sign-in.",
                  )
                : t("Couldn’t finish connecting {name}. Try again.", { name: label });
      toast(msg, true);
    }
  }, [socialReturn, clearSocialReturn, refreshSocialAccounts, toast, t]);
  useEffect(() => {
    const to = EVT[section];
    if (to) {
      go(`/curate/${to}${item ? `/${item}` : ""}`, { replace: true });
      return;
    }
    if (cid && c && cid === c.id) {
      if (typeof location !== "undefined" && (location.pathname.includes(cid) || location.pathname.includes(encodeURIComponent(cid)))) {
        go(`/embassy${section ? `/${section}` : ""}${item ? `/${item}` : ""}`, { replace: true });
      }
      return;
    }
    if (cid && !c && !wait) go("/embassy", { replace: true });
  }, [cid, c, wait, section, item, go]);
  const scroller = useRef<HTMLElement>(null);
  const scrolled = useRef(new Set<() => void>());
  const onScroll = useCallback((listener: () => void) => {
    scrolled.current.add(listener);
    return () => void scrolled.current.delete(listener);
  }, []);
  const scrolling = useMemo(() => ({ ref: scroller, onScroll }), [onScroll]);
  const cityId = c?.id;
  useLayoutEffect(() => {
    void cityId;
    void section;
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [cityId, section]);

  if (!c) {
    const rootPlain = <PageBar title={title} picture={<Picture art="acropolis" />} back={{ label: t("Home"), go: () => go("/") }} />;
    const rootBar = renderFactorySlot("city.bar", { title, picture: { art: "acropolis" } }, { fallback: rootPlain });
    const rootLine = renderFactorySlot("city.line", {});
    return (
      <NoCity
        t={t}
        wait={wait}
        title={title}
        cityId={here}
        cityName={cityName}
        inviterOnly={inviterOnly}
        section={section}
        bar={rootBar}
        line={rootLine}
        go={go}
      />
    );
  }
  const steward = isSteward(c, me);
  const base = "/embassy";
  const href = (k: string): string => (k ? `${base}/${k}` : base);
  const run = (fn: () => unknown) => async (): Promise<void> => {
    try {
      await fn();
    } catch (x) {
      toast(said(x), true);
    }
  };
  const desk: Desk = {
    props,
    c,
    me,
    base,
    ...(cityHandle === undefined ? {} : { cityHandle }),
    names,
    t,
    steward,
    closed,
    run,
    open: setSheet,
    sheet: sheet !== null,
    scroller: scrolling,
  };
  const side = steward && SIDE.has(section);
  const mine = steward ? myMotions(c, me).length : 0;
  const brokenSocial = (state.socialAccounts ?? []).filter((a) => a.broken).length;
  const badgeOf = (k: string): number => (k === "gate" ? c.pending.length : k === "council" ? mine : k === "social" ? brokenSocial : 0);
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
    nav =
      section === "foundations" || section === "settings"
        ? item === "keys"
          ? "providers"
          : "capabilities"
        : section === "allies"
          ? "capabilities"
          : section;
    body =
      nav === "council" ? (
        <Motions desk={desk} />
      ) : nav === "coords" ? (
        <Coords desk={desk} />
      ) : nav === "charter" ? (
        <Charter c={c} t={t} />
      ) : nav === "providers" ? (
        <ProvidersPage desk={desk} />
      ) : nav === "social" ? (
        <SocialPage desk={desk} />
      ) : nav === "quota" ? (
        <QuotaPage desk={desk} item={item} personDid={subItem ? decodeURIComponent(subItem) : ""} />
      ) : nav === "channels" ? (
        <ChannelsPage desk={desk} />
      ) : (
        <CapabilitiesPage desk={desk} />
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
      ) : nav === "roles" ? (
        <CityRolesPage t={t} renderSlot={renderSlot} />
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
  const allItems = groups.flatMap((g) => g.items);
  const tabs = allItems.filter((s) => s.tab);
  const fromAll = steward && nav !== ALL && nav !== "" && !tabs.some((s) => s.key === nav);
  const isReviewSub = steward && !side && (section === "review" || (section === "gate" && item !== ""));
  const isInvitesSub = steward && !side && (section === "invites" || section === "visas" || section === "links");
  const isPersonSub = steward && !side && nav === "people" && item !== "";
  const subBack = isReviewSub || isInvitesSub ? `${base}/gate` : isPersonSub ? `${base}/people` : fromAll ? href(ALL) : undefined;
  const subTitle = isReviewSub
    ? t("Review One by One", { $ctx: "Title: review one join application at a time" })
    : isInvitesSub
      ? t("All Invitations")
      : isPersonSub
        ? t("Residents")
        : fromAll
          ? (allItems.find((s) => s.key === nav)?.label ?? title)
          : undefined;
  const subSplitAt = isPersonSub ? 1040 : fromAll ? 720 : undefined;
  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={<Picture art="acropolis" />}
      back={
        subBack ? { label: t("Back"), go: () => (props.up ? props.up(subBack) : go(subBack)) } : { label: t("Home"), go: () => go("/") }
      }
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      picture: { art: "acropolis" },
      ...(subBack
        ? {
            goBack: subBack,
            ...(subTitle ? { subTitle } : {}),
            ...(subSplitAt ? { splitAt: subSplitAt } : {}),
          }
        : {}),
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});
  const replacePeer = section !== "" ? { "data-replace": "" } : {};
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
                  <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)} {...replacePeer}>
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
          <div className="em-body">{body}</div>
        </main>
        <nav className="em-tabs" aria-label={title}>
          {tabs.map((s) => (
            <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)} {...replacePeer}>
              <span className="em-ti">
                <Ico name={s.icon} size={24} />
                {badgeOf(s.key) ? <i className="em-badge">{badgeOf(s.key)}</i> : null}
              </span>
              <span className="em-tl">{s.label}</span>
            </a>
          ))}
          {steward ? (
            <a href={href(ALL)} className={nav === ALL || fromAll ? "on" : ""} aria-current={cur(ALL)} {...replacePeer}>
              <span className="em-ti">
                <Ico name="grid" size={24} />
                {tabs.some((s) => s.key === "council") || !mine ? null : <i className="em-badge">{mine}</i>}
              </span>
              <span className="em-tl">{t("All", { $ctx: "Embassy mobile bottom bar: list all sections" })}</span>
            </a>
          ) : null}
        </nav>
      </div>
      <Sheets
        sheet={closed && sheet?.kind !== "link" ? null : sheet}
        state={state}
        props={props}
        c={c}
        {...(cityHandle === undefined ? {} : { cityHandle })}
        me={me}
        names={names}
        t={t}
        open={setSheet}
        close={close}
      />
    </div>
  );
}

function NoCity({
  t,
  wait,
  title,
  cityId,
  cityName,
  inviterOnly,
  section,
  bar,
  line,
  go,
}: {
  readonly t: T;
  readonly wait: boolean;
  readonly title: string;
  readonly cityId: string;
  readonly cityName: string;
  readonly inviterOnly: boolean;
  readonly section: string;
  readonly bar: ReactNode;
  readonly line: ReactNode;
  readonly go: EmbassyProps["go"];
}): ReactNode {
  const groups: readonly Group[] = inviterOnly ? [{ items: INVITER(t) }] : GROUPS(t);
  const allItems = groups.flatMap((g) => g.items);
  const tabs = allItems.filter((s) => s.tab);
  const href = (k: string): string => (k ? `/embassy/${k}` : "/embassy");
  const nav = allItems.some((s) => s.key === section) ? section : "";
  return (
    <div className="frame em-frame">
      {bar}
      {line}
      {wait ? (
        <div className="em">
          <aside className="em-rail">
            <div className="em-standing">
              <CityMark c={{ id: cityId || "embassy", logo: "" }} size={34} />
              <span className="grow">
                <b>{cityName || title}</b>
                <span>{title}</span>
              </span>
            </div>
            <nav className="em-nav" aria-label={title}>
              {groups.map((g) => (
                <div key={g.title || g.items[0]?.key || ""} className="em-group">
                  {g.title ? <p className="em-group-t">{g.title}</p> : null}
                  {g.items.map((s) => (
                    <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""}>
                      <Ico name={s.icon} />
                      <span className="grow">{s.label}</span>
                    </a>
                  ))}
                </div>
              ))}
            </nav>
          </aside>
          <main className="em-scroll">
            <div className="em-body">
              <SectionSkeleton variant="rows" rows={5} label={title} />
            </div>
          </main>
          <nav className="em-tabs" aria-label={title}>
            {tabs.map((s) => (
              <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""}>
                <span className="em-ti">
                  <Ico name={s.icon} size={24} />
                </span>
                <span className="em-tl">{s.label}</span>
              </a>
            ))}
            {!inviterOnly ? (
              <a href={href(ALL)} className={section === ALL ? "on" : ""}>
                <span className="em-ti">
                  <Ico name="grid" size={24} />
                </span>
                <span className="em-tl">{t("All", { $ctx: "Embassy mobile bottom bar: list all sections" })}</span>
              </a>
            ) : null}
          </nav>
        </div>
      ) : (
        <div className="em-nocity">
          <EmptyState
            title={t("Only coordinators and inviters can open this.")}
            action={
              <button type="button" className="em-b primary" onClick={() => go("/")}>
                {t("Home")}
              </button>
            }
          />
        </div>
      )}
    </div>
  );
}

const APPS_OWNER = { sub: "apps" } as const;
function CityAppsPage({ t, renderSlot }: { readonly t: T; readonly renderSlot: EmbassyProps["renderSlot"] }): ReactNode {
  return (
    <>
      <Head title={t("City Apps", { $ctx: "Embassy section: which apps this city installs for everyone and which are taken down" })} />
      <div className="em-set">
        <div className="em-stack">
          <Card>{renderSlot("embassy.apps", APPS_OWNER)}</Card>
        </div>
      </div>
    </>
  );
}

const ROLES_OWNER = { sub: "roles" } as const;
function CityRolesPage({ t, renderSlot }: { readonly t: T; readonly renderSlot: EmbassyProps["renderSlot"] }): ReactNode {
  return (
    <>
      <Head title={t("Role Groups", { $ctx: "Embassy section: special roles and composable groups of people" })} />
      <div className="em-set">
        <div className="em-stack">
          <Card>{renderSlot("embassy.roles", ROLES_OWNER)}</Card>
        </div>
      </div>
    </>
  );
}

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
