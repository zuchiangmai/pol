import {
  hashCommandInput,
  type Infer,
  type StudyBook,
  type StudyEvidence,
  type StudyLesson,
  type StudyState,
  s,
  studyLessonsSchema,
  studyStateSchema,
} from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import type { WritingSample } from "./writing-lessons.ts";

type Area = StudyBook["areas"][number];
const stateSchema = s.object({ base: studyStateSchema, local: studyStateSchema });
type Mirror = Infer<typeof stateSchema>;
interface Reply {
  readonly revision: string;
  readonly state: string;
  readonly learned: string;
  readonly pending: boolean;
  readonly conflict: boolean;
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const combine = <T extends string>(base: readonly T[], mine: readonly T[], theirs: readonly T[], max: number) =>
  [...new Set([...theirs.filter((x) => !base.includes(x) || mine.includes(x)), ...mine.filter((x) => !base.includes(x))])].slice(-max);

function mergeArea(base: Area, mine: Area, theirs: Area): Area {
  const rules = equal(theirs.rules, base.rules) ? mine.rules : theirs.rules;
  const disabled = combine(base.disabled ?? [], mine.disabled ?? [], theirs.disabled ?? [], 6);
  const changed = (item: Area) => !equal(item.rules, base.rules) || !equal(item.disabled ?? [], base.disabled ?? []);
  const previous = changed(mine) ? (changed(theirs) ? undefined : mine) : theirs;
  return {
    id: mine.id,
    title: theirs.title === base.title ? mine.title : theirs.title,
    brief: theirs.brief === base.brief ? mine.brief : theirs.brief,
    jobs: combine(base.jobs, mine.jobs, theirs.jobs, 50),
    excluded: combine(base.excluded, mine.excluded, theirs.excluded, 50),
    examples: combine(base.examples, mine.examples, theirs.examples, 50),
    ignored: combine(base.ignored, mine.ignored, theirs.ignored, 128),
    rules,
    ...(disabled.length ? { disabled } : {}),
    ...(previous?.previous ? { previous: previous.previous, previousDisabled: previous.previousDisabled ?? [] } : {}),
  };
}

export function mergeStudyBook(base: StudyBook, mine: StudyBook, theirs: StudyBook): StudyBook {
  if (mine.revision === base.revision || mine.revision === theirs.revision) return theirs;
  if (base.revision === theirs.revision) return mine;
  const areas: Area[] = [];
  for (const other of theirs.areas) {
    const old = base.areas.find((a) => a.id === other.id);
    const here = mine.areas.find((a) => a.id === other.id);
    if (!old) areas.push(other);
    else if (here) areas.push(mergeArea(old, here, other));
  }
  for (const a of mine.areas) {
    if (!base.areas.some((b) => b.id === a.id) && !areas.some((b) => b.id === a.id)) areas.push(a);
  }
  const chosen = mine.current === base.current ? theirs.current : mine.current;
  const data = {
    enabled: mine.enabled === base.enabled ? theirs.enabled : mine.enabled,
    current: areas.some((a) => a.id === chosen) ? chosen : "",
    areas,
  };
  return { ...data, revision: hashCommandInput(data).slice(0, 32) };
}

export function studySignal(job: string, sample: WritingSample): StudyEvidence {
  return {
    job,
    event: hashCommandInput({ event: sample.event }),
    draftId: hashCommandInput({ draftId: sample.draftId }),
    version: sample.version,
    changed: sample.changed,
    example: sample.example,
  };
}

export function mergeSignals(ack: readonly StudyEvidence[], local: readonly StudyEvidence[], server: readonly StudyEvidence[]) {
  const merged = new Map(server.map((item) => [item.job, item]));
  const previous = new Map(ack.map((item) => [item.job, item]));
  const next = new Map(local.map((item) => [item.job, item]));
  for (const [job, item] of previous) {
    if (!next.has(job) && merged.get(job)?.version === item.version) merged.delete(job);
  }
  for (const [job, item] of next) {
    if (previous.get(job)?.version === item.version) continue;
    const remote = merged.get(job);
    if (remote && !item.changed.length && remote.version !== previous.get(job)?.version) continue;
    merged.delete(job);
    merged.set(job, item);
  }
  return [...merged.values()].slice(-250);
}

function decode(reply: Reply, empty: StudyBook) {
  const data: unknown = reply.state ? JSON.parse(reply.state) : { book: empty, evidence: [] };
  const lessons: unknown = JSON.parse(reply.learned);
  if (!studyStateSchema.is(data) || !studyLessonsSchema.is(lessons) || typeof reply.revision !== "string") return;
  return { data, lessons, pending: reply.pending, revision: reply.revision };
}

type StudyContext = Pick<DemosCtx, "svc.agent" | "data" | "clock">;
export function createStudySync(
  ctx: StudyContext,
  empty: StudyBook,
  active: (scope: string) => string | undefined,
  read: (scope: string) => StudyBook,
  commit: (scope: string, before: StudyBook, next: StudyBook, valid: () => boolean, install: () => Promise<void>) => Promise<void>,
) {
  const mirrors = new Map<string, Mirror>();
  const results = new Map<string, readonly StudyLesson[]>();
  const busy = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const scheduled = new Map<string, number>();
  const verified = new Map<string, number>();
  let generation = 0;
  const blank: StudyState = { book: empty, evidence: [] };
  const initial: Mirror = { base: blank, local: blank };
  const key = (scope: string) => "sync." + scope;
  function reset() {
    generation++;
    mirrors.clear();
    results.clear();
    busy.clear();
    again.clear();
    scheduled.clear();
    verified.clear();
  }
  function load(scope: string, value: ValueMap) {
    if (typeof value.sync !== "string") return;
    try {
      const saved: unknown = JSON.parse(value.sync);
      if (stateSchema.is(saved)) mirrors.set(scope, saved);
    } catch {
      return;
    }
  }
  async function store(scope: string, bot: string, record: Mirror) {
    if (equal(mirrors.get(scope) ?? initial, record)) return;
    await ctx.data.write("demos/bots", key(scope), { kind: "study", bot, sync: JSON.stringify(record) });
    if (active(scope) === bot) mirrors.set(scope, record);
  }
  function retry(scope: string, delay: number) {
    if (!ctx.clock.pause || scheduled.has(scope)) return;
    const current = generation;
    scheduled.set(scope, current);
    void ctx.clock
      .pause(delay)
      .then(() => {
        if (current !== generation || scheduled.get(scope) !== current) return;
        scheduled.delete(scope);
        if (active(scope)) void sync(scope);
      })
      .catch(() => {});
  }
  async function exchange(scope: string) {
    const agent = ctx["svc.agent"];
    const bot = active(scope);
    if (!agent || !bot) return;
    const session = generation;
    const live = () => generation === session && active(scope) === bot && !!ctx["svc.agent"];
    const before = read(scope);
    const mirror = mirrors.get(scope) ?? initial;
    const valid = () => live() && before === read(scope) && mirror === (mirrors.get(scope) ?? initial);
    let remote = decode(await agent.call("study-read", { bot }), empty);
    if (!remote || !valid()) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const book = mergeStudyBook(mirror.base.book, before, remote.data.book);
      const evidence = mergeSignals(mirror.base.evidence, mirror.local.evidence, remote.data.evidence);
      const candidate = { book, evidence };
      if (!studyStateSchema.is(candidate)) return;
      if (book.revision !== remote.data.book.revision || !equal(remote.data.evidence, evidence)) {
        const reply = await agent.call("study-save", { bot, base: remote.revision, state: JSON.stringify(candidate) });
        remote = decode(reply, empty);
        if (!remote || !valid()) return;
        if (reply.conflict) continue;
      }
      const done = remote;
      const next = done.data.book;
      const retained = { ...mirror.local, book: empty };
      const record = { base: { book: next, evidence: retained.evidence }, local: retained };
      const lessons = done.pending ? [] : done.lessons;
      const confirm = () => verified.set(scope, (verified.get(scope) ?? 0) + 1);
      if (done.pending) retry(scope, 4000);
      if (equal(record, mirror) && equal(results.get(scope) ?? [], lessons) && next.revision === before.revision) {
        confirm();
        return;
      }
      await commit(scope, before, next, valid, async () => {
        await store(scope, bot, record);
        if (live()) {
          results.set(scope, lessons);
          confirm();
        }
      });
      return;
    }
    retry(scope, 5000);
  }
  function sync(scope: string): Promise<void> {
    if (!active(scope) || !ctx["svc.agent"]) return Promise.resolve();
    const running = busy.get(scope);
    if (running) {
      again.add(scope);
      return running;
    }
    const session = generation;
    const operation = exchange(scope)
      .catch(() => {
        if (generation === session && (mirrors.has(scope) || read(scope).revision)) retry(scope, 30000);
      })
      .finally(() => {
        if (generation !== session) return;
        busy.delete(scope);
        if (again.delete(scope)) void sync(scope);
      });
    busy.set(scope, operation);
    return operation;
  }
  async function collect(scope: string, records: ReadonlyMap<string, WritingSample>, unavailable: ReadonlySet<string>) {
    const bot = active(scope);
    if (!bot || (!ctx["svc.agent"] && !mirrors.has(scope))) return;
    const mirror = mirrors.get(scope) ?? initial;
    const local = new Map(mirror.local.evidence.map((x) => [x.job, x]));
    const book = read(scope);
    for (const [job, sample] of records) {
      if (sample.changed.length || book.areas.some((a) => a.examples.includes(job))) local.set(job, studySignal(job, sample));
      else local.delete(job);
    }
    for (const job of unavailable) local.delete(job);
    const evidence = [...local.values()].slice(-250);
    if (equal(evidence, mirror.local.evidence)) return;
    const changed = new Set(
      [...local.keys(), ...mirror.local.evidence.map((x) => x.job)].filter(
        (id) => local.get(id)?.version !== mirror.local.evidence.find((x) => x.job === id)?.version,
      ),
    );
    results.set(scope, results.get(scope)?.filter((item) => !item.jobs.some((id) => changed.has(id))) ?? []);
    await store(scope, bot, { base: mirror.base, local: { book: empty, evidence } });
    void sync(scope);
  }
  async function beforeTurn(scope: string) {
    if (!active(scope)) return false;
    if (!mirrors.has(scope) && !read(scope).revision && !results.has(scope) && !busy.has(scope)) return true;
    await busy.get(scope);
    const seen = verified.get(scope);
    await sync(scope);
    return active(scope) !== undefined && verified.get(scope) !== seen && !unsent(scope);
  }
  const unsent = (scope: string) => {
    const m = mirrors.get(scope) ?? initial;
    return read(scope).revision !== m.base.book.revision || !equal(m.base.evidence, m.local.evidence);
  };
  return { reset, load, sync, collect, unsent, beforeTurn, lessons: (scope: string) => results.get(scope) ?? [] };
}
