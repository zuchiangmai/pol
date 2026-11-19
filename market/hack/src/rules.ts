// One event's hackathon, folded from its records by V0.2's rules (sibian-os
// src/lib/hack.js). Pure: the same records, in whatever order they arrived,
// give the same hackathon, and anyone can fold them again.
//
// - The setup that counts is the newest one signed by someone who runs the
//   event: a host when it was signed (co-hosts by the event's host list), or a
//   coordinator of the city (judged now: pol knows who holds that office, not
//   who held it when a record was signed).
// - Projects, edits and joins are walked in the order they were signed (the
//   same moment: by CID). Each person is in one project: the one they last
//   made or joined. Anything signed after the deadline does not count.
// - A judge's marks count only from the setup's judges, never on their own
//   project; the newest per judge and project (a ranking: per judge) counts.
// - Publishing is the first hack/open by a publisher (the host, or whoever
//   first opened the hackathon). It names the score and rank records that
//   count; nothing signed after changes the results.
// - Results: in score mode, each judge's weighted mean, averaged over the
//   judges; in rank mode, Borda points (n−k for place k of n). Equal scores
//   share a place; ties go to more judges, then to who handed in first.

import { ref } from "@pol/app-kit";
import {
  ABOUT_MAX,
  CRITERIA_MAX,
  FILE_MAX,
  FILE_TYPES,
  FILES_MAX,
  type Hackathon,
  type HackCriterion,
  type HackEvent,
  type HackFile,
  type HackJudged,
  type HackLink,
  type HackMode,
  type HackOpen,
  type HackProject,
  type HackRank,
  type HackResult,
  type HackScore,
  JUDGES_MAX,
  LINE_MAX,
  LINKS_MAX,
  MODES,
  NAME_MAX,
  TEAM_DEFAULT,
  TEAM_MAX,
  TITLE_MAX,
} from "@pol/app-kit/views/hack";
import type { EditBody, JoinBody, OpenBody, ProjectBody, RankBody, ScoreBody, SetupBody } from "./records.ts";

/** The part of a record the rules read. */
export interface Signed<T> {
  readonly cid: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly body: T;
  readonly pending?: boolean;
}

/** The city's hackathon records, every event's. */
export interface HackRecords {
  readonly setups: readonly Signed<SetupBody>[];
  readonly projects: readonly Signed<ProjectBody>[];
  readonly edits: readonly Signed<EditBody>[];
  readonly joins: readonly Signed<JoinBody>[];
  readonly scores: readonly Signed<ScoreBody>[];
  readonly ranks: readonly Signed<RankBody>[];
  readonly opens: readonly Signed<OpenBody>[];
}

export const NO_RECORDS: HackRecords = { setups: [], projects: [], edits: [], joins: [], scores: [], ranks: [], opens: [] };

/** Whether `who` was on the event's host list at `at` (now, when no time is given): the events kind's hostAt. */
function hostAt(log: HackEvent["hostLog"], who: string, at = Number.POSITIVE_INFINITY): boolean {
  let cur: readonly string[] = [];
  for (const turn of log) {
    if (turn.at > at) break;
    cur = turn.hosts;
  }
  return cur.includes(who);
}

/** A file's name in a record: its CID (base32, as the kernel writes it), or the SHA-256 V0.2 wrote. */
const FILE_ID = /^(b[a-z2-7]{20,120}|[0-9a-f]{64})$/;
const HOUR = 3_600_000;
/** No criteria written: one, unnamed (the view says 总分). */
const CRITERIA_NONE: readonly HackCriterion[] = [{ name: "", w: 1 }];

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const int = (v: unknown, lo: number, hi: number, d: number): number => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v as number)) : d);
const ids = (list: unknown, max: number): string[] =>
  Array.isArray(list)
    ? [...new Set(list.filter((x): x is string => typeof x === "string" && x !== "" && x.length <= 600))].slice(0, max)
    : [];
const byTime = (a: Signed<unknown>, b: Signed<unknown>): number => a.at - b.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0);
/** When an event ends; V0.2 gave an event with no end three hours. */
export const endOf = (e: HackEvent): number => (Number.isFinite(e.end) && e.end > e.start ? e.end : e.start + 3 * HOUR);

/** Links: http(s) only; the card the submitter fetched (title, summary, site) goes with the link. */
export function cleanLinks(list: unknown): HackLink[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .filter((x) => typeof x.url === "string" && /^https?:\/\/[^\s]+$/i.test(x.url.trim()) && x.url.length <= 500)
    .slice(0, LINKS_MAX)
    .map((x) => {
      const card = { title: str(x.title, 120), desc: str(x.desc, 280), site: str(x.site, 60) };
      return {
        url: (x.url as string).trim(),
        name: str(x.name, 40),
        ...Object.fromEntries(Object.entries(card).filter(([, v]) => v !== "")),
      };
    });
}

/** Files: PDF or PPTX, named by their SHA-256, with a size within the limit. */
export function cleanFiles(list: unknown): HackFile[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .filter(
      (x) =>
        FILE_ID.test(typeof x.file === "string" ? x.file : "") &&
        Number.isInteger(x.size) &&
        (x.size as number) > 0 &&
        (x.size as number) <= FILE_MAX &&
        typeof x.type === "string" &&
        FILE_TYPES[x.type] !== undefined,
    )
    .slice(0, FILES_MAX)
    .map((x) => ({ file: x.file as string, size: x.size as number, type: x.type as string, name: str(x.name, 120) }));
}

interface Content {
  title: string;
  line: string;
  about: string;
  team: string[];
  links: HackLink[];
  files: HackFile[];
}

/** A project's content, written whole each time. `members` lists the creator and the invited; the team is the invited. */
function content(b: Partial<ProjectBody> & EditBody, team: number, by: string): Content {
  const links = b.links !== undefined ? cleanLinks(b.links) : cleanLinks(b.link === undefined ? [] : [{ url: b.link, name: "" }]);
  return {
    title: str(b.title, TITLE_MAX),
    line: str(b.line, LINE_MAX),
    about: str(b.about, ABOUT_MAX),
    team: ids(
      (b.members ?? []).filter((x) => x !== by),
      TEAM_MAX,
    ).slice(0, team - 1),
    links,
    files: cleanFiles(b.files),
  };
}

interface Setup {
  on: boolean;
  by: string;
  at: number;
  id: string;
  mode: HackMode;
  criteria: HackCriterion[];
  judges: string[];
  due: number;
  team: number;
  /** pol's first version could close submissions by hand. */
  accepting: boolean;
}

function cleanSetup(r: Signed<SetupBody> | undefined, e: HackEvent): Setup {
  const b: Partial<SetupBody> = r?.body ?? {};
  const weights = Array.isArray(b.weights) ? b.weights : [];
  const criteria = (Array.isArray(b.criteria) ? b.criteria : [])
    .map((name, i) => ({ name: str(name, NAME_MAX), w: int(weights[i], 1, 5, 1) }))
    .filter((c) => c.name !== "")
    .slice(0, CRITERIA_MAX);
  return {
    // pol's first version wrote no `on`: a setup it signed opened the hackathon.
    on: r !== undefined && b.on !== false,
    by: r?.by ?? "",
    at: r?.at ?? 0,
    id: r?.cid ?? "",
    mode: MODES.includes(b.mode as HackMode) ? (b.mode as HackMode) : "score",
    criteria: criteria.length > 0 ? criteria : CRITERIA_NONE.map((c) => ({ ...c })),
    judges: ids(b.judges, JUDGES_MAX),
    due: Number.isFinite(b.due) ? (b.due as number) : endOf(e),
    team: int(b.team, 1, TEAM_MAX, TEAM_DEFAULT),
    accepting: b.open !== false,
  };
}

/** Who may set up and publish besides the host: the city's coordinators, and the clock. */
export interface Judged {
  readonly coordinators: ReadonlySet<string>;
  readonly now: () => number;
}

type Project = Omit<HackProject, "members" | "gone" | "pending" | keyof Content> &
  Content & { gone: boolean; pending: boolean; members: Set<string> };

/** The hackathon of event `e`. */
export function hackathon(records: HackRecords, e: HackEvent, judged: Judged): Hackathon {
  // A host then (co-hosts by the event's host list), or a coordinator (pol knows only who holds the office now).
  const runs = (who: string, at?: number): boolean => !!who && (hostAt(e.hostLog, who, at) || judged.coordinators.has(who));
  const setups = records.setups.filter((r) => r.key === e.id && runs(r.by, r.at)).sort(byTime);
  const s = cleanSetup(setups.at(-1), e);
  // Publishers are fixed by public records: the host, the event's creator, and whoever signed the first setup that counts.
  const publishers = [...new Set([e.host, e.by, setups[0]?.by].filter((x): x is string => typeof x === "string" && x !== ""))];
  const opens = records.opens.filter((r) => r.key === e.id && publishers.includes(r.by)).sort(byTime);
  const first = opens[0];
  const open: HackOpen | null = first
    ? { id: first.cid, by: first.by, at: first.at, ids: Array.isArray(first.body.ids) ? new Set(ids(first.body.ids, 5000)) : null }
    : null;
  const inTime = (r: Signed<unknown>): boolean => r.at <= s.due;
  const can = (who: string): boolean => e.going.has(who) || e.here.has(who) || e.hosts.includes(who);

  // Projects and members: walked in the order signed; each person's newest making or joining decides where they are.
  const mine = records.projects.filter((r) => r.body.event === e.id);
  const refs = new Set(mine.map((r) => ref(r.by, r.key)));
  type Step = { kind: "project"; r: Signed<ProjectBody> } | { kind: "edit"; r: Signed<EditBody> } | { kind: "join"; r: Signed<JoinBody> };
  const steps: Step[] = [
    ...mine.map((r): Step => ({ kind: "project", r })),
    ...records.edits.filter((r) => refs.has(r.key)).map((r): Step => ({ kind: "edit", r })),
    ...records.joins.filter((r) => r.key === e.id && refs.has(r.body.project)).map((r): Step => ({ kind: "join", r })),
  ]
    .filter((step) => inTime(step.r))
    .sort((a, b) => byTime(a.r, b.r));
  const byId = new Map<string, Project>();
  const memberOf = new Map<string, string>();
  for (const step of steps) {
    const { r } = step;
    if (step.kind === "project") {
      if (!can(r.by)) continue;
      const id = ref(r.by, r.key);
      byId.set(id, {
        id,
        by: r.by,
        at: r.at,
        gone: false,
        pending: r.pending === true,
        members: new Set(),
        ...content(step.r.body, s.team, r.by),
      });
      memberOf.set(r.by, id);
      continue;
    }
    const p = byId.get(step.kind === "join" ? step.r.body.project : r.key);
    if (!p || p.gone) continue;
    if (step.kind === "edit") {
      if (memberOf.get(r.by) !== p.id) continue;
      if (step.r.body.gone === true) {
        p.gone = true;
        continue;
      }
      Object.assign(p, content(step.r.body, s.team, p.by));
      if (r.pending === true) p.pending = true;
    } else if (step.r.body.off === true) {
      if (memberOf.get(r.by) === p.id) memberOf.delete(r.by);
    } else if (p.team.includes(r.by)) memberOf.set(r.by, p.id);
  }
  // Members: of those who point at a project, its creator and whoever is still on its invitation list.
  for (const [who, pid] of memberOf) {
    const p = byId.get(pid);
    if (p && !p.gone && (who === p.by || p.team.includes(who))) p.members.add(who);
  }
  for (const [who, pid] of [...memberOf]) if (!byId.get(pid)?.members.has(who)) memberOf.delete(who);
  for (const [id, p] of byId) if (p.gone || p.members.size === 0) byId.delete(id);
  const projects = [...byId.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Judges' marks: only from today's judges, only those the publication names; the newest per judge and project.
  const judge = (r: Signed<unknown>): boolean => s.judges.includes(r.by) && (!open || (open.ids ? open.ids.has(r.cid) : r.at <= open.at));
  const scores = new Map<string, HackScore>();
  for (const r of records.scores.filter(judge).sort(byTime)) {
    const p = byId.get(r.key);
    const v = r.body.scores;
    if (!p || p.members.has(r.by) || !Array.isArray(v) || v.length !== s.criteria.length) continue;
    if (!v.every((x) => Number.isInteger(x) && x >= 1 && x <= 5)) continue;
    scores.set(`${r.by} ${p.id}`, { by: r.by, p: p.id, s: v, at: r.at, id: r.cid });
  }
  const ranks = new Map<string, HackRank>();
  for (const r of records.ranks.filter((x) => x.key === e.id && judge(x)).sort(byTime)) {
    if (!Array.isArray(r.body.order)) continue;
    ranks.set(r.by, { by: r.by, order: ids(r.body.order, 500), at: r.at, id: r.cid });
  }

  function results(): HackResult[] {
    const rows = projects.map((p) => ({
      id: p.id,
      title: p.title,
      score: null as number | null,
      judges: 0,
      by: [] as HackJudged[],
      place: 0,
    }));
    const row = new Map(rows.map((x) => [x.id, x]));
    const byJudge = (a: HackJudged, b: HackJudged): number => (a.judge < b.judge ? -1 : 1);
    if (s.mode === "score") {
      const wsum = s.criteria.reduce((a, c) => a + c.w, 0);
      for (const x of scores.values()) {
        const r = row.get(x.p);
        if (!r) continue;
        r.by.push({ judge: x.by, avg: x.s, total: x.s.reduce((a, v, i) => a + v * (s.criteria[i]?.w ?? 1), 0) / wsum });
      }
      for (const r of rows) {
        r.by.sort(byJudge);
        r.judges = r.by.length;
        r.score = r.judges ? r.by.reduce((a, x) => a + ("total" in x ? x.total : 0), 0) / r.judges : null;
      }
    } else {
      for (const x of ranks.values()) {
        const order = x.order.filter((id) => row.has(id) && !byId.get(id)?.members.has(x.by));
        order.forEach((id, k) => {
          row.get(id)?.by.push({ judge: x.by, rank: k + 1, points: order.length - 1 - k });
        });
      }
      for (const r of rows) {
        r.by.sort(byJudge);
        r.judges = r.by.length;
        r.score = r.judges ? r.by.reduce((a, x) => a + ("points" in x ? x.points : 0), 0) : null;
      }
    }
    const at = new Map(projects.map((p, i) => [p.id, i]));
    rows.sort(
      (a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || b.judges - a.judges || (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0),
    );
    rows.forEach((r, i) => {
      const before = rows[i - 1];
      r.place = before && r.score !== null && before.score !== null && Math.abs(before.score - r.score) < 1e-9 ? before.place : i + 1;
    });
    return rows;
  }

  const { accepting, ...shown } = s;
  return {
    ...shown,
    open,
    publishers,
    projects,
    byId,
    memberOf,
    scores,
    ranks,
    results,
    runs,
    canPublish: (who) => !!who && publishers.includes(who),
    closed: (now = judged.now()) => !accepting || now > s.due,
    isJudge: (who) => !!who && s.judges.includes(who),
  };
}
