import { type ActionOutcome, hashCommandInput, type Infer, recapSource, s } from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { hexId } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import { type LearningAction, type LearningView, WRITING_RULES, type WritingRule, type WritingSuggestion } from "./learning-types.ts";
import { type DemosSnapshot, type DemosTaskDetail, isPlainRecord, resolveBotConnectedPlugins } from "./model.ts";
import { writeConflict } from "./operations.ts";
import { canReceiveInPost, childDrafts, verifiedArticle } from "./recap-delivery.ts";
import { analyzeWriting, type WritingSample } from "./writing-lessons.ts";

const rule = s.oneOf(...WRITING_RULES);
const jobs = s.array(s.text(200), 50);
const area = s.object({
  id: s.string(24),
  title: s.string(80),
  brief: s.string(600),
  jobs,
  excluded: jobs,
  examples: jobs,
  ignored: s.array(s.text(64), 128),
  rules: s.array(rule, 6),
  previous: s.optional(s.array(rule, 6)),
  trial: s.optional(s.object({ id: s.text(64), rule, requests: s.array(s.object({ job: s.text(200), before: jobs }), 8) })),
});
const bookSchema = s.object({ revision: s.string(32), enabled: s.boolean(), current: s.string(24), areas: s.array(area, 25) });
type Area = Infer<typeof area>;
type Book = Infer<typeof bookSchema>;
const initial: Area = { id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] };
const empty: Book = { revision: "", enabled: true, current: "", areas: [initial] };
const selected = (book: Book) => book.areas.find((item) => item.id === book.current) ?? initial;
const add = (ids: readonly string[], id: string) => [...ids.filter((x) => x !== id), id];
const omit = (ids: readonly string[], id: string) => ids.filter((x) => x !== id);
const keyFor = (city: string, owner: string, bot: string) => "learning." + hashCommandInput({ city, owner, bot });
const changed = (book: Book, item: Area): Book => ({ ...book, areas: book.areas.map((x) => (x.id === item.id ? item : x)) });
const opening = (value: WritingRule) => value === "idea" || value === "question" || value === "example";
const apply = (rules: readonly WritingRule[], value: WritingRule) => [
  ...rules.filter((x) => x !== value && !(opening(x) && opening(value))),
  value,
];

function included(local: Area, job: string) {
  return (!local.id || local.jobs.includes(job)) && !local.excluded.includes(job);
}
function proposals(local: Area, samples: ReadonlyMap<string, WritingSample>, enabled: boolean) {
  const result: WritingSuggestion[] = [];
  for (const rule of WRITING_RULES) {
    if (local.rules.includes(rule)) continue;
    const demonstrations: WritingSample[] = [];
    const edits: WritingSample[] = [];
    for (const [job, sample] of samples) {
      if (local.examples.includes(job) && sample.example.includes(rule)) demonstrations.push(sample);
      if (
        enabled &&
        included(local, job) &&
        sample.changed.includes(rule) &&
        !edits.some((s) => s.event === sample.event || s.draftId === sample.draftId)
      )
        edits.push(sample);
    }
    const example = demonstrations.length > 0;
    if (!example && edits.length < 2) continue;
    const evidence = example ? demonstrations : edits;
    const id = hashCommandInput({ rule, versions: evidence.map((s) => s.version).sort() });
    if (!local.ignored.includes(id)) result.push({ id, rule, example, titles: evidence.map((s) => s.title) });
  }
  return result;
}

function revise(book: Book, action: LearningAction, view: LearningView, newId: string): Book | undefined {
  const current = selected(book);
  const replace = (item: Area) => changed(book, item);
  const exists = (id: string) => book.areas.some((x) => x.id === id);
  const { trial, previous, ...base } = current;
  switch (action.type) {
    case "refresh":
      return book;
    case "review":
      return { ...book, enabled: action.enabled };
    case "create":
    case "edit": {
      const title = action.title.trim(),
        brief = action.brief.trim();
      if (!title || title.length > 80 || brief.length > 600) return;
      if (action.type === "edit") return action.id && current.id === action.id ? replace({ ...current, title, brief }) : undefined;
      if (book.areas.length >= 25 || exists(newId)) return;
      return { ...book, current: newId, areas: [...book.areas, { ...initial, id: newId, title, brief }] };
    }
    case "select":
      return exists(action.id ?? "") ? { ...book, current: action.id ?? "" } : undefined;
    case "remove":
      return action.id && exists(action.id)
        ? { ...book, current: book.current === action.id ? "" : book.current, areas: book.areas.filter((x) => x.id !== action.id) }
        : undefined;
    case "link":
    case "unlink":
    case "include":
    case "example":
    case "exclude": {
      const job = action.job;
      if (action.type === "exclude" || action.type === "unlink")
        return replace({
          ...base,
          ...(previous ? { previous } : {}),
          jobs: action.type === "unlink" ? omit(current.jobs, job) : current.jobs,
          excluded: add(current.excluded, job).slice(-50),
          examples: omit(current.examples, job),
        });
      if (!view.sources.some((x) => x.job === job && x.available)) return;
      const next = {
        ...current,
        excluded: omit(current.excluded, job),
        jobs: current.id ? add(current.jobs, job).slice(-50) : current.jobs,
      };
      if (action.type === "link") return current.id ? replace(next) : undefined;
      return replace({
        ...next,
        examples: action.type === "example" ? add(current.examples, job) : current.examples,
      });
    }
    case "accept":
    case "try":
    case "dismiss": {
      const suggestion = view.suggestions.find((x) => x.id === action.id);
      if (!suggestion) return;
      const { id, rule } = suggestion;
      if (action.type === "try") return replace({ ...current, trial: { id, rule, requests: [] } });
      const ignored = add(current.ignored, id).slice(-128);
      if (action.type === "dismiss")
        return replace({ ...base, ignored, ...(previous ? { previous } : {}), ...(trial && trial.id !== id ? { trial } : {}) });
      return replace({ ...base, ignored, previous: base.rules, rules: apply(base.rules, rule) });
    }
    case "disable":
      return base.rules.includes(action.rule)
        ? replace({ ...base, previous: base.rules, rules: base.rules.filter((x) => x !== action.rule) })
        : undefined;
    case "undo":
      return previous ? replace({ ...base, rules: previous }) : undefined;
    case "cancel-trial":
      return replace({ ...base, ...(previous ? { previous } : {}) });
  }
}

export function createLearning(
  ctx: Pick<DemosCtx, "data" | "random" | "commandBus">,
  snapshot: () => DemosSnapshot,
  tasks: () => readonly DemosTaskDetail[],
  notify: (switched: boolean) => void,
) {
  const books = new Map<string, Book>();
  const samples = new Map<string, Map<string, WritingSample>>();
  const missing = new Map<string, Set<string>>();
  const key = (snap: DemosSnapshot) => keyFor(snap.city ?? "", snap.me, snap.activeBot.id);
  const live = (scope: string) => {
    const snap = snapshot();
    return (
      snap.canManageCity && snap.activeBot.scope === "self" && key(snap) === scope && snap.bots.some((b) => b.id === snap.activeBot.id)
    );
  };
  const read = (scope: string) => books.get(scope) ?? empty;
  const load = (rows: readonly { key: string; value: ValueMap }[], city: string, owner: string) => {
    books.clear();
    samples.clear();
    missing.clear();
    for (const { key, value } of rows) {
      if (
        value.kind !== "learning" ||
        typeof value.bot !== "string" ||
        typeof value.state !== "string" ||
        key !== keyFor(city, owner, value.bot)
      )
        continue;
      const book = parse(value.state);
      if (book) books.set(key, book);
    }
  };
  function parse(text: string) {
    try {
      const book: unknown = JSON.parse(text);
      if (bookSchema.is(book) && book.areas[0]?.id === "" && book.areas.some((x) => x.id === book.current)) return book;
    } catch {
      return;
    }
  }
  function view(city: string, owner: string, bot: string, details: readonly DemosTaskDetail[], canRead: boolean): LearningView {
    const scope = keyFor(city, owner, bot);
    const book = read(scope);
    const local = selected(book);
    const available = details.filter(
      (task) => task.bot === bot && task.owner === owner && task.scope === "self" && task.postDraftId && verifiedArticle(task),
    );
    const ids = new Set([...available.map((task) => task.job), ...local.examples]);
    const currentSamples = new Map<string, WritingSample>();
    const sources = [...ids].map((job) => {
      const task = available.find((t) => t.job === job);
      const sample = canRead && task ? samples.get(scope)?.get(job) : undefined;
      if (sample && sample.draftId === task?.postDraftId && included(local, job)) currentSamples.set(job, sample);
      return {
        job,
        title: sample?.title ?? task?.deliverables[0]?.title ?? job,
        linked: local.jobs.includes(job),
        included: included(local, job),
        example: local.examples.includes(job),
        available: canRead && !!task && !missing.get(scope)?.has(job),
      };
    });
    const suggestions = proposals(local, currentSamples, book.enabled);
    return {
      bot,
      revision: hashCommandInput({ scope, version: book.revision, evidence: suggestions.map((x) => x.id) }),
      projects: book.areas.filter((x) => x.id).map(({ id, title, brief, jobs }) => ({ id, title, brief, jobs })),
      ...(book.current ? { current: book.current } : {}),
      enabled: book.enabled,
      sources,
      suggestions,
      rules: local.rules,
      ...(local.trial && suggestions.some((item) => item.id === local.trial?.id) ? { trial: local.trial.rule } : {}),
      undo: !!local.previous,
    };
  }
  const sample = async (scope: string, job: string) => {
    const snap = snapshot();
    const task = tasks().find((t) => t.job === job);
    if (
      !live(scope) ||
      !snap.city ||
      !task?.postDraftId ||
      task.bot !== snap.activeBot.id ||
      !canReceiveInPost(snap, task) ||
      !verifiedArticle(task)
    )
      return;
    const source = recapSource(task.events.findLast((e) => e.kind === "routine")?.data ?? "");
    if (!source) return;
    const result = await ctx.commandBus
      ?.invoke("post", "show", { id: task.postDraftId, recapJob: task.job, recapVersion: source.id })
      .catch(() => undefined);
    if (
      !result?.ok ||
      !isPlainRecord(result.data) ||
      result.data.recapJob !== job ||
      result.data.recapVersion !== source.id ||
      !live(scope) ||
      !canReceiveInPost(snapshot(), task) ||
      !tasks().includes(task)
    )
      return;
    return analyzeWriting(task, result.data, snap.city);
  };
  let queue = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>) {
    const next = queue.then(fn);
    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  async function refresh(scope: string, book: Book) {
    const local = selected(book);
    const evidence = new Map<string, WritingSample>();
    const unavailable = new Set<string>();
    const inputs =
      snapshot()
        .learning?.sources.filter((x) => x.included && (book.enabled || x.example))
        .slice(0, 50)
        .map((x) => x.job) ?? [];
    for (const job of inputs) {
      if (!live(scope)) return;
      const item = await sample(scope, job);
      if (item) evidence.set(job, item);
      else unavailable.add(job);
    }
    if (live(scope)) {
      samples.set(scope, evidence);
      missing.set(scope, unavailable);
    }
  }
  async function synced(scope: string) {
    const row = (await ctx.data.read("demos/bots")).find((row) => row.key === scope);
    if (!live(scope)) return false;
    const saved = row && typeof row.value.state === "string" ? parse(row.value.state) : undefined;
    if (row && !saved) return false;
    if ((saved ?? empty).revision === read(scope).revision) return true;
    books.set(scope, saved ?? empty);
    samples.delete(scope);
    missing.delete(scope);
    notify(true);
    return false;
  }
  async function save(scope: string, book: Book) {
    const next = { ...book, revision: hexId(ctx.random.bytes(16)) };
    if (!bookSchema.is(next) || !(await synced(scope)) || !live(scope)) return false;
    const bot = snapshot().activeBot.id;
    const switched = book.current !== read(scope).current;
    await ctx.data.write("demos/bots", scope, { kind: "learning", bot, state: JSON.stringify(next) });
    if (!live(scope)) return false;
    books.set(scope, next);
    if (switched) {
      samples.delete(scope);
      missing.delete(scope);
    }
    notify(switched);
    return true;
  }
  type Result = ActionOutcome<{ readonly saved: boolean }>;
  function change(action: LearningAction): Promise<Result> {
    const scope = key(snapshot());
    return serialize<Result>(async () => {
      const before = snapshot().learning;
      if (
        !live(scope) ||
        !before ||
        before.bot !== action.bot ||
        (action.type !== "refresh" && before.revision !== action.revision) ||
        !(await synced(scope))
      )
        return writeConflict();
      const book = read(scope);
      if (["accept", "try", "dismiss", "refresh"].includes(action.type)) {
        await refresh(scope, book);
        if (!live(scope)) return writeConflict();
        notify(false);
      }
      const current = snapshot().learning;
      if (!current || (action.type !== "refresh" && current.revision !== action.revision)) return writeConflict();
      if ("job" in action && ["include", "link", "example"].includes(action.type) && !(await sample(scope, action.job)))
        return writeConflict();
      const next = revise(book, action, current, hexId(ctx.random.bytes(12)));
      if (!next) return writeConflict();
      if (next !== book) {
        if (!(await save(scope, next))) return writeConflict();
        if (["create", "select", "remove", "review", "exclude", "include", "unlink", "example", "edit"].includes(action.type)) {
          await refresh(scope, next);
          if (live(scope)) notify(false);
        }
      }
      return { ok: true, data: { saved: true } };
    }).catch(() => ({ ok: false, error: { code: "unavailable", retryable: true, messageKey: "Could not update learning." } }));
  }
  function linkTask(id: string, job: string) {
    const scope = key(snapshot());
    return serialize(async () => {
      const book = read(scope),
        item = book.areas.find((x) => x.id === id);
      if (item && !item.jobs.includes(job)) await save(scope, changed(book, { ...item, jobs: add(item.jobs, job).slice(-50) }));
    });
  }
  async function styles(bot: string, previous?: DemosTaskDetail) {
    const snap = snapshot(),
      scope = key(snap);
    if (!live(scope) || bot !== snap.activeBot.id) return [];
    const grants = resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins);
    if (!grants.includes("archive") || !grants.includes("post")) return [];
    return serialize(async () => {
      if (!(await synced(scope))) return [];
      const book = read(scope),
        local = selected(book);
      if (!local.trial) return local.rules;
      for (const prior of local.trial.requests) {
        const parent = tasks().find((t) => t.job === prior.job);
        if (!parent || [...childDrafts(parent)].some((id) => !prior.before.includes(id))) {
          const { trial, ...rest } = local;
          await save(scope, changed(book, rest));
          return local.rules;
        }
        const state =
          parent.job === previous?.job && parent.events.at(-1)?.kind === "user" && (parent.events.at(-1)?.seq ?? 0) < 0
            ? previous.state
            : parent.state;
        if (state !== "done" && state !== "failed" && state !== "stopped") return local.rules;
      }
      await refresh(scope, book);
      if (!live(scope)) return [];
      notify(false);
      const trial = local.trial;
      if (!snapshot().learning?.suggestions.some((s) => s.id === trial.id)) {
        const { trial: stale, ...rest } = local;
        await save(scope, changed(book, rest));
        return local.rules;
      }
      return apply(local.rules, trial.rule);
    });
  }
  function sent(bot: string, job: string, styles: readonly string[]) {
    const scope = key(snapshot());
    return serialize(async () => {
      if (!live(scope) || snapshot().activeBot.id !== bot) return;
      const book = read(scope),
        item = selected(book);
      if (!item.trial || !styles.includes(item.trial.rule) || item.trial.requests.some((p) => p.job === job)) return;
      const parent = tasks().find((t) => t.job === job);
      const before = parent ? [...childDrafts(parent)].slice(-50) : [];
      await save(
        scope,
        changed(book, { ...item, trial: { ...item.trial, requests: [...item.trial.requests, { job, before }].slice(-8) } }),
      );
    }).catch(() => {});
  }
  function observed(task: DemosTaskDetail) {
    const snap = snapshot(),
      scope = key(snap);
    if (!live(scope) || task.bot !== snap.activeBot.id || task.owner !== snap.me || task.scope !== "self") return;
    const children = [...childDrafts(task)];
    if (!children.length) return;
    const current = read(scope);
    if (
      !current.areas.some(
        (x) =>
          x.trial?.requests.some((r) => r.job === task.job) ||
          (x.id && x.jobs.includes(task.job) && children.some((job) => !x.jobs.includes(job))),
      )
    )
      return;
    void serialize(async () => {
      const book = read(scope);
      let next = book;
      for (const item of book.areas) {
        const { trial, ...base } = item;
        const linked = item.id && item.jobs.includes(task.job) ? [...new Set([...item.jobs, ...children])].slice(-50) : item.jobs;
        const request = trial?.requests.find((r) => r.job === task.job);
        const consumed = request && children.some((job) => !request.before.includes(job));
        if (consumed || linked.some((job, i) => item.jobs[i] !== job)) {
          const kept = consumed ? base : item;
          next = changed(next, { ...kept, jobs: linked });
        }
      }
      if (next !== book) await save(scope, next);
    }).catch(() => {});
  }
  return {
    view,
    load,
    change,
    linkTask,
    styles,
    sent,
    observed,
    draftTitle: async (job: string) => (await sample(key(snapshot()), job))?.title,
    current: (city: string, owner: string, bot: string) => read(keyFor(city, owner, bot)).current || undefined,
  };
}
