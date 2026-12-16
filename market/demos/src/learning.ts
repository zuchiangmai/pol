import {
  type ActionOutcome,
  hashCommandInput,
  recapSource,
  type StudyBook,
  studyBookSchema,
  studyLessons,
  writingOpening,
} from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { hexId } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import type { LearnedStyle, LearningAction, LearningView, WritingRule } from "./learning-types.ts";
import { type DemosSnapshot, type DemosTaskDetail, isPlainRecord, resolveBotConnectedPlugins } from "./model.ts";
import { writeConflict } from "./operations.ts";
import { canReceiveInPost, childDrafts, verifiedArticle } from "./recap-delivery.ts";
import { createStudySync, studySignal } from "./study-sync.ts";
import { analyzeWriting, type WritingSample } from "./writing-lessons.ts";

type Book = StudyBook;
type Area = Book["areas"][number];
const initial: Area = { id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] };
const empty: Book = { revision: "", enabled: true, current: "", areas: [initial] };
const selected = (book: Book) => book.areas.find((item) => item.id === book.current) ?? initial;
const add = (ids: readonly string[], id: string) => [...ids.filter((x) => x !== id), id];
const omit = (ids: readonly string[], id: string) => ids.filter((x) => x !== id);
const keyFor = (city: string, owner: string, bot: string) => "learning." + hashCommandInput({ city, owner, bot });
const changed = (book: Book, item: Area): Book => ({ ...book, areas: book.areas.map((x) => (x.id === item.id ? item : x)) });
const opening = writingOpening;
const apply = (rules: readonly WritingRule[], value: WritingRule) => [
  ...rules.filter((x) => x !== value && !(opening(x) && opening(value))),
  value,
];

function included(local: Area, job: string) {
  return (!local.id || local.jobs.includes(job)) && !local.excluded.includes(job);
}
function revise(book: Book, action: LearningAction, view: LearningView, newId: string): Book | undefined {
  const current = selected(book);
  const replace = (item: Area) => changed(book, item);
  const exists = (id: string) => book.areas.some((x) => x.id === id);
  const { previous, previousDisabled, ...base } = current;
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
          ...current,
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
    case "disable":
    case "restore":
    case "enable": {
      const { rule, type } = action;
      const disabled = current.disabled ?? [];
      const active = view.rules.includes(rule);
      if (type === "disable" && !active) return;
      if (type === "restore" && !disabled.includes(rule)) return;
      if (type === "enable" && (active || disabled.includes(rule))) return;
      return replace({
        ...base,
        previous: current.rules,
        previousDisabled: disabled,
        rules: type === "enable" ? apply(current.rules, rule) : current.rules,
        disabled: type === "disable" ? [...disabled, rule] : disabled.filter((x) => x !== rule),
      });
    }
    case "undo":
      return previous ? replace({ ...base, rules: previous, disabled: previousDisabled ?? [] }) : undefined;
  }
}

export function createLearning(
  ctx: Pick<DemosCtx, "data" | "random" | "commandBus" | "domain.post" | "clock" | "svc.agent">,
  snapshot: () => DemosSnapshot,
  tasks: () => readonly DemosTaskDetail[],
  notify: (switched: boolean) => void,
) {
  let reusable: (() => boolean) | undefined;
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
    reusable = undefined;
    sync.reset();
    books.clear();
    samples.clear();
    missing.clear();
    for (const { key, value } of rows) {
      if (value.kind === "study" && typeof value.bot === "string" && key === "sync." + keyFor(city, owner, value.bot)) {
        sync.load(keyFor(city, owner, value.bot), value);
        continue;
      }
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
      if (!studyBookSchema.is(book) || book.areas[0]?.id !== "" || !book.areas.some((x) => x.id === book.current)) return;
      return {
        current: book.current,
        enabled: book.enabled,
        revision: book.revision,
        areas: book.areas.map((value) => {
          const { id, title, brief, jobs, excluded, examples, ignored, rules, disabled, previous, previousDisabled } = value;
          const area = {
            id,
            title,
            brief,
            jobs,
            excluded,
            examples,
            ignored,
            rules,
            ...(disabled ? { disabled } : {}),
            ...(previous ? { previous } : {}),
            ...(previousDisabled ? { previousDisabled } : {}),
          };
          const trial = "trial" in value && isPlainRecord(value.trial) && typeof value.trial.id === "string" ? value.trial : undefined;
          if (!area.disabled && previous?.length === rules.length + 1 && rules.every((rule) => previous.includes(rule))) {
            area.disabled = previous.filter((rule) => !rules.includes(rule));
          }
          return trial && typeof trial.id === "string" ? { ...area, ignored: add(area.ignored, trial.id).slice(-128) } : area;
        }),
      };
    } catch {
      return;
    }
  }
  function view(
    city: string,
    owner: string,
    bot: string,
    details: readonly DemosTaskDetail[],
    canRead: boolean,
    ownerOpening = false,
  ): LearningView {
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
    const disabled = local.disabled ?? [];
    const manual = local.rules.filter((rule) => !disabled.includes(rule));
    const learned: LearnedStyle[] = [];
    if (book.enabled && canRead) {
      const fixed = ownerOpening || manual.some(opening);
      const signals = [...currentSamples].map(([job, item]) => studySignal(job, item));
      const here = studyLessons(local, signals, fixed);
      const known = new Map(sources.map((x) => [x.job, x.title]));
      const remote = sync
        .lessons(scope)
        .filter(
          (x) =>
            x.area === local.id &&
            !manual.includes(x.rule) &&
            !disabled.includes(x.rule) &&
            !local.ignored.includes(x.id) &&
            (!opening(x.rule) || (!fixed && !here.some((v) => opening(v.rule)))) &&
            x.jobs.every((job) => included(local, job) && (!x.example || local.examples.includes(job))) &&
            !here.some((v) => v.rule === x.rule),
        );
      for (const x of [...here, ...remote]) {
        const titles = x.jobs.flatMap((job) => {
          const title = known.get(job) ?? details.find((t) => t.job === job && t.owner === owner && t.bot === bot)?.deliverables[0]?.title;
          return title && (currentSamples.has(job) || title !== job) ? [title] : [];
        });
        learned.push({ id: x.id, rule: x.rule, example: x.example, titles });
      }
    }
    return {
      bot,
      revision: hashCommandInput({ scope, version: book.revision, evidence: learned.map((x) => x.id) }),
      projects: book.areas.filter((x) => x.id).map(({ id, title, brief, jobs }) => ({ id, title, brief, jobs })),
      ...(book.current ? { current: book.current } : {}),
      enabled: book.enabled,
      ...(sync.unsent(scope) ? { unsent: true } : {}),
      sources,
      learned,
      disabled,
      rules: [...manual, ...learned.map((item) => item.rule)],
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
  const postEdits = () => {
    const post = ctx["domain.post"];
    return post && "edits" in post ? post.edits : undefined;
  };
  async function refresh(scope: string, book: Book) {
    reusable = undefined;
    const edits = postEdits();
    const revision = edits?.getSnapshot();
    const unchanged = () => postEdits() === edits && edits?.getSnapshot() === revision;
    const evidence = new Map<string, WritingSample>();
    const unavailable = new Set<string>();
    const inputs =
      snapshot()
        .learning?.sources.filter((x) => x.included && book.enabled)
        .slice(0, 50)
        .map((x) => x.job) ?? [];
    const details = tasks();
    const originals = inputs.map((job) => details.find((task) => task.job === job));
    for (const job of inputs) {
      if (!live(scope)) return;
      const item = await sample(scope, job);
      if (item) evidence.set(job, item);
      else unavailable.add(job);
    }
    if (live(scope)) {
      if (!unchanged()) {
        samples.delete(scope);
        missing.delete(scope);
        return;
      }
      if (book.enabled && canUseStyles(scope)) {
        await sync.collect(scope, evidence, unavailable);
        if (!live(scope) || !unchanged()) {
          samples.delete(scope);
          missing.delete(scope);
          return;
        }
      }
      samples.set(scope, evidence);
      missing.set(scope, unavailable);
      if (edits && !unavailable.size) {
        reusable = () => {
          if (!live(scope) || samples.get(scope) !== evidence || read(scope) !== book || !unchanged()) return false;
          const snap = snapshot();
          const current = snap.learning?.sources.filter((s) => s.included).slice(0, 50);
          const available = tasks();
          return (
            current?.length === originals.length &&
            originals.every((task, i) => !!task && task.job === current[i]?.job && available.includes(task) && canReceiveInPost(snap, task))
          );
        };
      }
    }
    return unchanged;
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
    if (!studyBookSchema.is(next) || !(await synced(scope)) || !live(scope)) return false;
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
    void sync.sync(scope);
    return true;
  }
  const sync = createStudySync(
    ctx,
    empty,
    (scope) => (live(scope) && !snapshot().cityClosed ? snapshot().activeBot.id : undefined),
    read,
    (scope, before, next, valid, install) =>
      serialize(async () => {
        if (!valid() || read(scope) !== before || !(await synced(scope))) return;
        const switched = before.current !== next.current;
        if (next.revision !== before.revision) {
          const bot = snapshot().activeBot.id;
          await ctx.data.write("demos/bots", scope, { kind: "learning", bot, state: JSON.stringify(next) });
          if (!live(scope)) return;
          books.set(scope, next);
          reusable = undefined;
          if (switched) {
            samples.delete(scope);
            missing.delete(scope);
          }
        }
        await install();
        if (live(scope)) notify(switched);
      }),
  );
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
      if (action.type === "refresh") void sync.sync(scope);
      if (action.type === "refresh" || action.type === "disable") {
        await refresh(scope, book);
        if (!live(scope)) return writeConflict();
        notify(false);
      }
      const current = snapshot().learning;
      if (!current || (action.type !== "refresh" && current.revision !== action.revision)) return writeConflict();
      if ("job" in action && action.type !== "unlink" && (action.type !== "exclude" || action.draft)) {
        const item = await sample(scope, action.job);
        if (!item) return writeConflict();
        if (
          "draft" in action &&
          action.draft &&
          (!book.enabled ||
            !canUseStyles(scope) ||
            item.draftId !== action.draft.id ||
            (action.draft.title && item.title !== action.draft.title))
        )
          return writeConflict();
      }
      const next = revise(book, action, current, hexId(ctx.random.bytes(12)));
      if (!next) return writeConflict();
      if (next !== book) {
        if (!(await save(scope, next))) return writeConflict();
        if (["create", "select", "remove", "review", "exclude", "include", "link", "unlink", "example", "edit"].includes(action.type)) {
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
  function canUseStyles(scope: string) {
    const snap = snapshot();
    if (!live(scope) || snap.cityClosed) return false;
    const grants = resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins);
    return grants.includes("archive") && grants.includes("post");
  }
  async function styles(bot: string) {
    const snap = snapshot(),
      scope = key(snap);
    if (bot !== snap.activeBot.id || !canUseStyles(scope)) return [];
    const project = snap.learning?.current;
    return serialize(async () => {
      if (!(await synced(scope)) || !canUseStyles(scope) || snapshot().learning?.current !== project) return [];
      const book = read(scope);
      if (book.enabled && snapshot().learning?.sources.some((s) => s.included)) {
        if (reusable?.()) return snapshot().learning?.rules ?? [];
        const unchanged = await refresh(scope, book);
        if (!canUseStyles(scope) || !(await synced(scope)) || read(scope) !== book) return [];
        if (!unchanged?.()) {
          samples.delete(scope);
          missing.delete(scope);
        }
        notify(false);
      }
      const view = snapshot().learning;
      return canUseStyles(scope) && view?.bot === bot && view.current === project ? view.rules : [];
    }).catch(() => []);
  }
  function observed(task: DemosTaskDetail) {
    const snap = snapshot(),
      scope = key(snap);
    if (!live(scope) || task.bot !== snap.activeBot.id || task.owner !== snap.me || task.scope !== "self") return;
    const children = [...childDrafts(task)];
    if (!children.length) return;
    if (!read(scope).areas.some((x) => x.id && x.jobs.includes(task.job) && children.some((job) => !x.jobs.includes(job)))) return;
    void serialize(async () => {
      const book = read(scope);
      let next = book;
      for (const item of book.areas) {
        if (!item.id || !item.jobs.includes(task.job) || children.every((job) => item.jobs.includes(job))) continue;
        next = changed(next, { ...item, jobs: [...new Set([...item.jobs, ...children])].slice(-50) });
      }
      if (next !== book) await save(scope, next);
    }).catch(() => {});
  }
  return {
    view,
    load,
    sync: () => sync.sync(key(snapshot())),
    beforeTurn: async (bot: string) => snapshot().activeBot.id === bot && sync.beforeTurn(key(snapshot())),
    dispose: sync.reset,
    change,
    linkTask,
    styles,
    observed,
    draftTitle: async (job: string) => (await sample(key(snapshot()), job))?.title,
    current: (city: string, owner: string, bot: string) => read(keyFor(city, owner, bot)).current || undefined,
  };
}
