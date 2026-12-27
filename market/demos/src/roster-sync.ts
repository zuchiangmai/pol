import { type AssistantRoster, hashCommandInput, parseAssistantRoster, shareableAssistant } from "@pol/app-kit";
import type { DemosPersonalBotRecord } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";

type Scope = { cityDid: string; me: string };
type Profiles = ReadonlyMap<string, DemosPersonalBotRecord>;
type Selection = Pick<AssistantRoster, "groups" | "main">;
type Local = { profiles: Profiles; roster: Selection; primary?: string | undefined };
const blank: AssistantRoster = { bots: [], main: "", groups: {} };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const mirrorKey = ({ cityDid, me }: Scope) => `roster-base.${hashCommandInput({ cityDid, me })}`;
export const personalBotKey = (cityDid: string, me: string, bot: string) => `personal.${hashCommandInput({ cityDid, me, bot })}`;
const rosterKey = ({ cityDid, me }: Scope) => `roster.prefs.${hashCommandInput({ cityDid, me })}`;

function migratePersonalRoster(roster: AssistantRoster): AssistantRoster {
  const polBot = roster.bots.find((b) => b.id === "pol");
  const demosBot = roster.bots.find((b) => b.id === "demos");
  const hasGroupPol = Object.hasOwn(roster.groups, "pol");
  if (!polBot && roster.main !== "pol" && !hasGroupPol) return roster;
  let bots = [...roster.bots];
  if (polBot && !demosBot) {
    bots = bots.map((b) => (b.id === "pol" ? { ...b, id: "demos", name: b.name === "Pol" ? "Demos" : b.name } : b));
  } else if (polBot && demosBot) {
    if (demosBot.removed && !polBot.removed) {
      bots = bots
        .filter((b) => b.id !== "pol")
        .map((b) => (b.id === "demos" ? { ...polBot, id: "demos", name: polBot.name === "Pol" ? "Demos" : polBot.name } : b));
    } else {
      bots = bots.filter((b) => b.id !== "pol");
    }
  }
  const groups = { ...roster.groups };
  if (hasGroupPol) {
    if (!Object.hasOwn(groups, "demos") && groups.pol) groups.demos = groups.pol;
    delete groups.pol;
  }
  return {
    bots,
    main: roster.main === "pol" ? "demos" : roster.main,
    groups,
  };
}

export function preferredApps(prior: readonly string[], granted: readonly string[], current: readonly string[]) {
  const keep = new Set(current);
  const next = new Set(prior.filter((id) => !granted.includes(id) || keep.has(id)));
  for (const id of current) if (!granted.includes(id)) next.add(id);
  return { preferredApps: [...next].slice(-32) };
}

const profile = ({ id, name, icon, prompt, preferredApps = [], removed, updatedAt }: DemosPersonalBotRecord) => ({
  id,
  name,
  icon,
  prompt,
  ...(preferredApps.length ? { preferredApps } : {}),
  removed,
  updatedAt,
});
const portable = ({ profiles, roster }: Local): AssistantRoster => ({
  bots: [...profiles.values()].map(profile).filter(shareableAssistant),
  main: roster.main,
  groups: roster.groups,
});

function merge(base: AssistantRoster, mine: AssistantRoster, theirs: AssistantRoster): AssistantRoster {
  const old = new Map(base.bots.map((bot) => [bot.id, bot]));
  const bots = new Map(theirs.bots.map((bot) => [bot.id, bot]));
  for (const bot of mine.bots) {
    const prev = old.get(bot.id);
    const peer = bots.get(bot.id);
    if (!peer) {
      if (!prev) bots.set(bot.id, bot);
      continue;
    }
    if (!prev || same(bot, prev) || peer.removed !== prev.removed) continue;
    const apps = preferredApps(peer.preferredApps ?? [], prev.preferredApps ?? [], bot.preferredApps ?? []);
    bots.set(bot.id, {
      id: bot.id,
      name: peer.name === prev.name ? bot.name : peer.name,
      icon: peer.icon === prev.icon ? bot.icon : peer.icon,
      prompt: peer.prompt === prev.prompt ? bot.prompt : peer.prompt,
      ...(apps.preferredApps.length ? apps : {}),
      removed: bot.removed,
      updatedAt: Math.max(bot.updatedAt, peer.updatedAt),
    });
  }
  const groups = new Map(Object.entries(theirs.groups));
  const prior = new Map(Object.entries(base.groups));
  const current = new Map(Object.entries(mine.groups));
  for (const id of new Set([...prior.keys(), ...current.keys()])) {
    if (prior.get(id) !== groups.get(id)) continue;
    const name = current.get(id);
    if (name) groups.set(id, name);
    else groups.delete(id);
  }
  return { bots: [...bots.values()], main: theirs.main === base.main ? mine.main : theirs.main, groups: Object.fromEntries(groups) };
}

type RosterReply = { readonly revision: string; readonly state: string; readonly conflict?: boolean };

export function createRosterSync(ctx: DemosCtx, read: (scope: Scope) => Local | undefined, install: (scope: Scope, next: Local) => void) {
  let base = blank;
  let generation = 0;
  let busy: Promise<void> | undefined;
  let again = false;
  let writes = Promise.resolve();
  let retrying = false;

  function serial<T>(write: () => Promise<T>): Promise<T> {
    const pending = writes.then(write);
    writes = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }

  const saveBot = ({ cityDid, me }: Scope, bot: DemosPersonalBotRecord) =>
    ctx.data.write("demos/bots", personalBotKey(cityDid, me, bot.id), {
      kind: "personal",
      cityDid,
      me,
      ...profile(bot),
      preferredApps: [...(bot.preferredApps ?? [])],
      role: bot.role,
      plugins: [...bot.plugins],
      ...(bot.restored ? { restored: true } : {}),
    });
  const saveSelection = (scope: Scope, next: Selection) =>
    ctx.data.write("demos/connectors", rosterKey(scope), { main: next.main, groups: next.groups });

  function reset() {
    generation++;
    base = blank;
    busy = undefined;
    again = false;
    retrying = false;
  }
  function load(scope: Scope, rows: readonly { key: string; value: Record<string, unknown> }[]) {
    const key = mirrorKey(scope);
    const state = rows.find((row) => row.key === key)?.value.state;
    const parsed = typeof state === "string" ? parseAssistantRoster(state) : undefined;
    base = parsed ? migratePersonalRoster(parsed) : blank;
  }

  async function exchange(scope: Scope, revision: number, initialReply?: RosterReply) {
    const agent = ctx["svc.demos"];
    if (!agent) return;
    const current = () => (generation === revision && ctx["svc.demos"] ? read(scope) : undefined);
    if (!current()) return;
    let reply: RosterReply;
    if (initialReply) {
      reply = initialReply;
    } else {
      const settings = await agent.call("settings-get", {});
      reply = { revision: settings.rosterRevision ?? "", state: settings.rosterState ?? "" };
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const local = current();
      if (!local || typeof reply.revision !== "string" || typeof reply.state !== "string") return;
      const before = portable(local);
      const rawRemote = reply.state ? parseAssistantRoster(reply.state) : blank;
      const remote = rawRemote ? migratePersonalRoster(rawRemote) : undefined;
      if (!remote) return;
      const mergedRoster = merge(base, before, remote);
      const primary = local.primary;
      const next =
        primary &&
        !base.main &&
        !remote.main &&
        !mergedRoster.main &&
        (primary === "demos"
          ? !mergedRoster.bots.some((b) => b.id === primary && b.removed)
          : mergedRoster.bots.some((b) => b.id === primary && !b.removed))
          ? { ...mergedRoster, main: primary }
          : mergedRoster;
      if (!same(next, remote)) {
        const state = JSON.stringify(next);
        if (!parseAssistantRoster(state)) return;
        const saved = await agent.call("settings-save", { rosterBase: reply.revision, rosterState: state });
        reply = {
          revision: saved.rosterRevision ?? "",
          state: saved.rosterState ?? "",
          ...(saved.conflict !== undefined ? { conflict: saved.conflict } : {}),
        };
        if (reply.conflict) {
          if (!current()) return;
          const fresh = await agent.call("settings-get", {});
          reply = { revision: fresh.rosterRevision ?? "", state: fresh.rosterState ?? "" };
          continue;
        }
        if (reply.conflict !== false || reply.state !== state) return;
      }
      await serial(async () => {
        const view = current();
        if (!view) return;
        const pending = portable(view);
        const merged = same(before, pending) ? next : merge(before, next, pending);
        const profiles = new Map(view.profiles);
        let changed = false;
        for (const bot of merged.bots) {
          const existing = profiles.get(bot.id);
          if (existing && (!shareableAssistant(profile(existing)) || same(profile(existing), bot))) continue;
          const record: DemosPersonalBotRecord = {
            ...bot,
            role: "general",
            plugins: existing?.plugins ?? [],
            ...(!existing || existing.restored ? { restored: true } : {}),
          };
          await saveBot(scope, record);
          if (!current()) return;
          profiles.set(bot.id, record);
          changed = true;
        }
        const roster = { main: merged.main, groups: merged.groups };
        if (!same(roster, view.roster)) {
          await saveSelection(scope, roster);
          if (!current()) return;
          changed = true;
        }
        if (!same(base, next)) {
          await ctx.data.write("demos/bots", mirrorKey(scope), { kind: "roster", state: JSON.stringify(next) });
          if (!current()) return;
          base = next;
        }
        if (changed) install(scope, { profiles, roster });
      });
      return;
    }
    retry(scope, revision);
  }

  function retry(scope: Scope, revision: number) {
    if (!ctx.clock.pause || generation !== revision || retrying) return;
    retrying = true;
    void ctx.clock
      .pause(30_000)
      .then(() => {
        if (generation !== revision) return;
        retrying = false;
        const local = read(scope);
        if (local && !same(portable(local), base)) void sync(scope);
      })
      .catch(() => {});
  }
  function sync(scope: Scope, initialReply?: RosterReply): Promise<void> {
    if (!ctx["svc.demos"] || !read(scope)) return Promise.resolve();
    if (busy) {
      again = true;
      return busy;
    }
    const revision = generation;
    busy = exchange(scope, revision, initialReply)
      .catch(() => retry(scope, revision))
      .finally(() => {
        if (generation !== revision) return;
        busy = undefined;
        if (again) {
          again = false;
          void sync(scope);
        }
      });
    return busy;
  }

  return { reset, load, sync, serial, saveBot, saveSelection };
}
