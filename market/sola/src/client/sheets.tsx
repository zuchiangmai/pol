import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { FROM, type SolaAccount, type SolaFollow, type SolaGroupRef } from "../model.ts";
import { here, said } from "./common.tsx";
import type { Names, SolaFace, SolaProps, T } from "./face.ts";
import { localTz, wall } from "./lib/ev.ts";
import { dayOf, type Group, type MemberGroup } from "./lib/sola.ts";

type City = { readonly id: string; readonly name: string };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const shut = (onClose: () => void) => (open: boolean) => {
  if (!open) onClose();
};

function Groups({
  gs,
  tag,
  pick,
  t,
}: {
  readonly gs: readonly Group[];
  readonly tag: (g: Group) => string;
  readonly pick: (g: Group) => void;
  readonly t: T;
}): ReactNode {
  return gs.map((g) => (
    <li key={g.id}>
      <button type="button" className="sl-group" onClick={() => pick(g)}>
        <span className="sl-gimg" style={g.image ? { backgroundImage: `url('${g.image}')` } : undefined} />
        <span className="sl-grow">
          <b>{g.nickname}</b>
          <span>
            @{g.name}
            {g.count !== null ? ` · ${t("{n, plural, one {# event} other {# events}}", { n: g.count })}` : ""}
          </span>
        </span>
        {tag(g) ? <i className="sl-pub">{tag(g)}</i> : null}
      </button>
    </li>
  ));
}

type Found = readonly Group[] | "bad" | null;

function useSearch(searchGroups: SolaFace["searchGroups"], q: string, now: boolean): Found {
  const [found, setFound] = useState<Found>(null);
  useEffect(() => {
    const words = q.trim();
    if (!words) {
      setFound(null);
      return;
    }
    let live = true;
    const timer = setTimeout(
      () =>
        searchGroups(words).then(
          (gs) => {
            if (live) setFound(gs);
          },
          () => {
            if (live) setFound("bad");
          },
        ),
      now ? 0 : 300,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, now, searchGroups]);
  return found;
}

function FoundList({
  found,
  pick,
  tag,
  t,
}: {
  readonly found: Found;
  readonly pick: (g: Group) => void;
  readonly tag: (g: Group) => string;
  readonly t: T;
}): ReactNode {
  return (
    <ul className="sl-groups">
      {found === "bad" ? (
        <li className="sl-sheet-meta">{t("Can’t connect to Social Layer")}</li>
      ) : found === null ? null : found.length ? (
        <Groups gs={found.slice(0, 12)} tag={tag} pick={pick} t={t} />
      ) : (
        <li className="sl-sheet-meta">{t("No results")}</li>
      )}
    </ul>
  );
}

export function GroupSheet({
  c,
  account,
  via,
  accountGroups,
  searchGroups,
  bindGroup,
  onClose,
  t,
}: {
  readonly c: City;
  readonly account: SolaAccount | null;
  readonly via: string;
  readonly accountGroups: SolaFace["accountGroups"];
  readonly searchGroups: SolaFace["searchGroups"];
  readonly bindGroup: SolaFace["bindGroup"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [mine, setMine] = useState<readonly MemberGroup[] | undefined>(account ? undefined : []);
  const [q, setQ] = useState("");
  const [now, setNow] = useState(false);
  const [err, setErr] = useState("");
  const found = useSearch(searchGroups, q, now);
  const typed = useRef(false);
  const PUBLISH: Readonly<Record<string, string>> = {
    everyone: t("Anyone can post", { $ctx: "Social Layer group: anyone can post events" }),
    member: t("Members can post", { $ctx: "Social Layer group: members can post events" }),
    manager: t("Only managers can post", { $ctx: "Social Layer group: only managers can post events" }),
  };
  const ROLE: Readonly<Record<string, string>> = {
    owner: t("Owner", { $ctx: "Role in a Social Layer group: owner" }),
    manager: t("Manager", { $ctx: "Role in a Social Layer group: manager" }),
    member: t("Member", { $ctx: "Role in a Social Layer group: member" }),
  };
  useEffect(() => {
    let live = true;
    const byName = (): void => {
      if (!live) return;
      setMine([]);
      if (!typed.current) {
        setNow(true);
        setQ(c.name);
      }
    };
    if (!account) byName();
    else
      accountGroups(account).then((gs) => {
        if (!gs.length) return byName();
        if (live) setMine(gs);
      }, byName);
    return () => {
      live = false;
    };
  }, [account, accountGroups, c.name]);
  const choose = async (g: Group): Promise<void> => {
    try {
      await bindGroup(c, { id: g.id, name: g.name, nickname: g.nickname } satisfies SolaGroupRef, account, via);
      onClose();
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Sheet open onOpenChange={shut(onClose)} title={t("Group to post to")} closeLabel={t("Close")} error={err} className="sl-sheet">
      <ul className="sl-groups sl-mine">
        {mine === undefined ? (
          <li className="sl-sheet-meta">{t("Searching…")}</li>
        ) : (
          <Groups gs={mine} tag={(g) => ROLE[(g as MemberGroup).role] || ROLE.member || ""} pick={choose} t={t} />
        )}
      </ul>
      <input
        className="sl-sheet-in"
        type="search"
        autoComplete="off"
        placeholder={t("Search groups")}
        aria-label={t("Search groups")}
        value={q}
        onChange={(e) => {
          typed.current = true;
          setNow(false);
          setQ(e.target.value);
        }}
      />
      <FoundList found={found} tag={(g) => PUBLISH[g.publish] ?? ""} pick={choose} t={t} />
      <p className="sl-sheet-meta">
        {t(
          "Public events this city has approved, and those it approves later, will be posted to this group, credited to each event’s host.",
        )}
      </p>
    </Sheet>
  );
}

export function UnbindSheet({
  c,
  unbindGroup,
  logout,
  onClose,
  t,
}: {
  readonly c: City;
  readonly unbindGroup: SolaFace["unbindGroup"];
  readonly logout: SolaFace["logout"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const yes = async (): Promise<void> => {
    setBusy(true);
    try {
      await unbindGroup(c);
      try {
        await logout(c);
      } catch {}
      onClose();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={shut(onClose)}
      title={t("Disconnect Social Layer?")}
      closeLabel={t("Cancel")}
      closable={!busy}
      error={err}
      className="sl-sheet"
    >
      <p className="sl-sheet-meta">
        {t("Events already posted stay on Social Layer. Events approved from now on won’t be posted.", { $key: true })}
      </p>
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn danger" disabled={busy} onClick={yes}>
          {t("Disconnect")}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={onClose}>
          {t("Cancel")}
        </button>
      </div>
    </Sheet>
  );
}

export function FollowSheet({
  c,
  searchGroups,
  follow,
  toast,
  onClose,
  t,
}: {
  readonly c: City;
  readonly searchGroups: SolaFace["searchGroups"];
  readonly follow: SolaFace["follow"];
  readonly toast: SolaProps["toast"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [q, setQ] = useState("");
  const found = useSearch(searchGroups, q, false);
  const choose = async (g: Group): Promise<void> => {
    onClose();
    try {
      await follow(c, { id: g.id, name: g.name, nickname: g.nickname }, true);
    } catch (x) {
      toast(said(x), true);
    }
  };
  return (
    <Sheet open onOpenChange={shut(onClose)} title={t("Follow a Group")} closeLabel={t("Close")} className="sl-sheet">
      <input
        className="sl-sheet-in"
        type="search"
        autoComplete="off"
        placeholder={t("Search groups")}
        aria-label={t("Search groups")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <FoundList found={found} tag={() => ""} pick={choose} t={t} />
      <p className="sl-sheet-meta">
        {t("When you follow a group, all its events appear on the monthly calendar. Only imported events go on the city’s calendar.", {
          $key: true,
        })}
      </p>
    </Sheet>
  );
}

export function ResidentSheet({
  c,
  a,
  residents,
  names,
  linkAccount,
  onClose,
  t,
}: {
  readonly c: City;
  readonly a: {
    readonly id: string;
    readonly name: string;
    readonly image: string;
    readonly url: string;
    readonly n: number;
    readonly who: string;
  };
  readonly residents: readonly string[];
  readonly names: Names;
  readonly linkAccount: SolaFace["linkAccount"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const all = residents.map((id) => ({ id, name: names.of(id) })).sort((x, y) => x.name.localeCompare(y.name));
  const dup = new Set(all.filter((x, i) => all.some((y, j) => i !== j && y.name === x.name)).map((x) => x.id));
  const words = q.trim().toLowerCase();
  const hits = all.filter((x) => !words || x.name.toLowerCase().includes(words) || x.id.startsWith(words)).slice(0, 30);
  const choose = async (who: string): Promise<void> => {
    try {
      await linkAccount(c, a, who);
      onClose();
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Sheet open onOpenChange={shut(onClose)} title={t("Link to a Resident")} closeLabel={t("Close")} error={err} className="sl-sheet">
      <p className="sl-sheet-meta" dir="auto">
        {a.name}
      </p>
      <input
        className="sl-sheet-in"
        type="search"
        autoComplete="off"
        placeholder={t("Search residents")}
        aria-label={t("Search residents")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="sl-groups">
        {hits.length ? (
          hits.map((x) => (
            <li key={x.id}>
              <button type="button" className="sl-group" onClick={() => choose(x.id)}>
                <span className="sl-sig">
                  <Sigil value={x.id} size={28} />
                </span>
                <span className="sl-grow">
                  <b dir="auto">{x.name}</b>
                  {dup.has(x.id) ? <span>{x.id.slice(0, 8)}</span> : null}
                </span>
              </button>
            </li>
          ))
        ) : (
          <li className="sl-sheet-meta">{t("No results")}</li>
        )}
      </ul>
    </Sheet>
  );
}

const wanted = (
  x: { readonly cancelled: boolean; readonly series: string },
  auto: { readonly since: string; readonly weekly: boolean },
  day: string,
): boolean => !x.cancelled && day >= auto.since && (auto.weekly || !x.series);
const shift = (k: string, n: number): string => new Date(Date.parse(`${k}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export function AutoSheet({
  c,
  f,
  useLayer,
  useNow,
  upcoming,
  between,
  tagsOf,
  autoOn,
  onClose,
  t,
}: SolaProps & { readonly c: City; readonly f: SolaFollow; readonly onClose: () => void }): ReactNode {
  const grant = useLayer((l) => (here(l, c.id) ? l.autos.get(f.group.id) : undefined));
  const was = grant?.auto ? grant : null;
  const events = useLayer((l) => l.events);
  const skips = useLayer((l) => (here(l, c.id) ? l.skips : new Set<string>()));
  const today = useNow((n) => wall(n, localTz()).key);
  const [since, setSince] = useState(() => was?.auto?.since || today);
  const [scope, setScope] = useState<"all" | "tags">(was?.tags.length ? "tags" : "all");
  const [tags, setTags] = useState<readonly string[]>(was ? was.tags : []);
  const [weekly, setWeekly] = useState(was?.auto ? was.auto.weekly : true);
  const [offered, setOffered] = useState<readonly string[] | undefined>(undefined);
  const [list, setList] = useState<
    | readonly { readonly id: string; readonly cancelled: boolean; readonly series: string; readonly start: number; readonly tz: string }[]
    | null
    | undefined
  >(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const initTags = useRef(tags);
  useEffect(() => {
    let live = true;
    tagsOf(f.group.id).then((xs) => {
      if (live) setOffered([...new Set([...initTags.current, ...xs])]);
    });
    return () => {
      live = false;
    };
  }, [f.group.id, tagsOf]);
  useEffect(() => {
    let live = true;
    const only = scope === "tags" ? tags : [];
    setList(undefined);
    Promise.all([
      upcoming(f.group.id, only),
      DAY.test(since) && since < today ? between(f.group.id, shift(since, -1), shift(today, 1), only) : [],
    ]).then(
      (lists) => {
        if (live) setList([...new Map(lists.flat().map((x) => [x.id, x])).values()]);
      },
      () => {
        if (live) setList(null);
      },
    );
    return () => {
      live = false;
    };
  }, [since, scope, tags, f.group.id, today, upcoming, between]);
  const count = (): string => {
    if (list === undefined) return t("Loading…");
    if (list === null || !DAY.test(since)) return "";
    const taken = new Set([...events.values()].filter((e) => e.polis === c.id && e.src?.from === FROM).map((e) => e.src?.id));
    const k = list.filter((x) => !taken.has(x.id) && !skips.has(x.id) && wanted(x, { since, weekly }, dayOf(x))).length;
    return t("{n, plural, one {# event matches} other {# events match}} · new ones are imported too", { n: k });
  };
  const yes = async (): Promise<void> => {
    const only = scope === "tags" ? tags : [];
    if (!DAY.test(since)) return setErr(t("Enter a start date first."));
    if (scope === "tags" && !only.length) return setErr(t("Choose a tag first."));
    setBusy(true);
    try {
      await autoOn(c, f, { since, tags: only, weekly });
      onClose();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  const flip = (x: string): void => setTags((had) => (had.includes(x) ? had.filter((y) => y !== x) : [...had, x].slice(0, 8)));
  return (
    <Sheet
      open
      onOpenChange={shut(onClose)}
      title={t("Auto-Import · {group}", { group: f.group.nickname })}
      closeLabel={t("Cancel")}
      closable={!busy}
      error={err}
      className="sl-sheet"
    >
      <label className="sl-lab">
        {t("Start date")}
        <input className="sl-sheet-in" type="date" value={since} onChange={(e) => setSince(e.target.value)} />
      </label>
      <div className="sl-af">
        <span className="sl-lab">{t("Scope")}</span>
        <div className="sl-seg" role="radiogroup" aria-label={t("Scope")}>
          {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as 策展's; a fieldset would bring its own frame */}
          <button
            type="button"
            role="radio"
            aria-checked={scope === "all"}
            className={scope === "all" ? "on" : ""}
            onClick={() => setScope("all")}
          >
            {t("All", { $ctx: "Scope: all events in the group" })}
          </button>
          {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as 策展's; a fieldset would bring its own frame */}
          <button
            type="button"
            role="radio"
            aria-checked={scope === "tags"}
            className={scope === "tags" ? "on" : ""}
            hidden={offered !== undefined && offered.length === 0}
            onClick={() => setScope("tags")}
          >
            {t("By Tag")}
          </button>
        </div>
        <div className="sl-chips" hidden={scope !== "tags"}>
          {(offered ?? []).map((x) => (
            <button key={x} type="button" className="sl-chip" aria-pressed={tags.includes(x)} onClick={() => flip(x)}>
              {x}
            </button>
          ))}
        </div>
      </div>
      <div className="sl-arow">
        <span className="sl-grow">{t("Weekly Recurring Events")}</span>
        <Switch className="sl-switch" aria-label={t("Weekly Recurring Events")} checked={weekly} onCheckedChange={setWeekly} />
      </div>
      <p className="sl-an" aria-live="polite">
        {count()}
      </p>
      <p className="sl-sheet-meta">
        {t("Imported events go on {city}’s calendar. Changes and cancellations on Social Layer sync to them.", {
          city: c.name,
          $key: true,
        })}
      </p>
      <p className="sl-sheet-meta">{t("This server signs for you. It stops when you step down.", { $key: true })}</p>
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn primary" disabled={busy} onClick={yes}>
          {t("Turn On", { $ctx: "Button: turn on automatic import" })}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={onClose}>
          {t("Cancel")}
        </button>
      </div>
    </Sheet>
  );
}

export function StopSheet({
  c,
  f,
  n,
  autoOff,
  onClose,
  t,
}: {
  readonly c: City;
  readonly f: SolaFollow;
  readonly n: number;
  readonly autoOff: SolaFace["autoOff"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const yes = async (): Promise<void> => {
    setBusy(true);
    try {
      await autoOff(c, f);
      onClose();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={shut(onClose)}
      title={t("Stop importing automatically?")}
      closeLabel={t("Cancel")}
      closable={!busy}
      error={err}
      className="sl-sheet"
    >
      <p className="sl-sheet-meta">
        {t("{n, plural, one {The # imported event stays in the calendar.} other {The # imported events stay in the calendar.}}", { n })}
      </p>
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn danger" disabled={busy} onClick={yes}>
          {t("Stop", { $ctx: "Button: stop automatic import" })}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={onClose}>
          {t("Cancel")}
        </button>
      </div>
    </Sheet>
  );
}
