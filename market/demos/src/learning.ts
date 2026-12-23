import { type ActionOutcome, hashCommandInput, type Infer, s } from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { hexId } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import type { LearningAction, LearningView } from "./learning-types.ts";
import { type DemosSnapshot, type DemosTaskDetail, isPlainRecord } from "./model.ts";
import { writeConflict } from "./outbox-sync.ts";
import { childDrafts } from "./recap-delivery.ts";

const areaSchema = s.object({
  id: s.string(24),
  title: s.string(80),
  brief: s.string(600),
  jobs: s.array(s.text(200), 50),
});
const bookSchema = s.object({
  revision: s.string(32),
  current: s.string(24),
  areas: s.array(areaSchema, 25),
});
type Book = Infer<typeof bookSchema>;
type Area = Book["areas"][number];

const initial: Area = { id: "", title: "", brief: "", jobs: [] };
const empty: Book = { revision: "", current: "", areas: [initial] };
const selected = (book: Book): Area => book.areas.find((item) => item.id === book.current) ?? initial;
const add = (ids: readonly string[], id: string): string[] => [...ids.filter((x) => x !== id), id];
const omit = (ids: readonly string[], id: string): string[] => ids.filter((x) => x !== id);
const keyFor = (city: string, owner: string, bot: string): string => "learning." + hashCommandInput({ city, owner, bot });
const changed = (book: Book, item: Area): Book => ({ ...book, areas: book.areas.map((x) => (x.id === item.id ? item : x)) });

function revise(book: Book, action: LearningAction, newId: string): Book | undefined {
  const current = selected(book);
  const replace = (item: Area): Book => changed(book, item);
  const exists = (id: string): boolean => book.areas.some((x) => x.id === id);
  switch (action.type) {
    case "create":
    case "edit": {
      const title = action.title.trim();
      const brief = action.brief.trim();
      if (!title || title.length > 80 || brief.length > 600) return;
      if (action.type === "edit") return action.id && current.id === action.id ? replace({ ...current, title, brief }) : undefined;
      if (book.areas.length >= 25 || exists(newId)) return;
      return { ...book, current: newId, areas: [...book.areas, { id: newId, title, brief, jobs: [] }] };
    }
    case "select":
      return exists(action.id ?? "") ? { ...book, current: action.id ?? "" } : undefined;
    case "remove":
      return action.id && exists(action.id)
        ? { ...book, current: book.current === action.id ? "" : book.current, areas: book.areas.filter((x) => x.id !== action.id) }
        : undefined;
    case "link":
      return current.id ? replace({ ...current, jobs: add(current.jobs, action.job).slice(-50) }) : undefined;
    case "unlink":
      return current.id ? replace({ ...current, jobs: omit(current.jobs, action.job) }) : undefined;
  }
}

export function createLearning(ctx: Pick<DemosCtx, "data" | "random">, snapshot: () => DemosSnapshot, notify: (switched: boolean) => void) {
  const books = new Map<string, Book>();
  const key = (snap: DemosSnapshot): string => keyFor(snap.city ?? "", snap.me, snap.activeBot.id);
  const live = (scope: string): boolean => {
    const snap = snapshot();
    return (
      snap.canManageCity && snap.activeBot.scope === "self" && key(snap) === scope && snap.bots.some((b) => b.id === snap.activeBot.id)
    );
  };
  const read = (scope: string): Book => books.get(scope) ?? empty;

  function parse(text: string): Book | undefined {
    try {
      const raw: unknown = JSON.parse(text);
      if (!isPlainRecord(raw) || !Array.isArray(raw.areas)) return;
      const areas: Area[] = [];
      for (const item of raw.areas) {
        if (!isPlainRecord(item)) return;
        const candidate = { id: item.id, title: item.title, brief: item.brief, jobs: item.jobs };
        if (!areaSchema.is(candidate)) return;
        areas.push(candidate);
      }
      const candidate = {
        revision: typeof raw.revision === "string" ? raw.revision : "",
        current: typeof raw.current === "string" ? raw.current : "",
        areas,
      };
      if (!bookSchema.is(candidate) || candidate.areas[0]?.id !== "" || !candidate.areas.some((x) => x.id === candidate.current)) return;
      return candidate;
    } catch {
      return;
    }
  }

  const load = (rows: readonly { key: string; value: ValueMap }[], city: string, owner: string): void => {
    books.clear();
    for (const { key: rowKey, value } of rows) {
      if (
        value.kind !== "learning" ||
        typeof value.bot !== "string" ||
        typeof value.state !== "string" ||
        rowKey !== keyFor(city, owner, value.bot)
      )
        continue;
      const book = parse(value.state);
      if (book) books.set(rowKey, book);
    }
  };

  function view(city: string, owner: string, bot: string): LearningView {
    const scope = keyFor(city, owner, bot);
    const book = read(scope);
    return {
      bot,
      revision: hashCommandInput({ scope, version: book.revision }),
      projects: book.areas.filter((x) => x.id).map(({ id, title, brief, jobs }) => ({ id, title, brief, jobs })),
      ...(book.current ? { current: book.current } : {}),
    };
  }

  let queue = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn);
    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async function synced(scope: string): Promise<boolean> {
    const row = (await ctx.data.read("demos/bots")).find((item) => item.key === scope);
    if (!live(scope)) return false;
    const saved = row && typeof row.value.state === "string" ? parse(row.value.state) : undefined;
    if (row && !saved) return false;
    if ((saved ?? empty).revision === read(scope).revision) return true;
    books.set(scope, saved ?? empty);
    notify(true);
    return false;
  }

  async function save(scope: string, book: Book): Promise<boolean> {
    const next: Book = { ...book, revision: hexId(ctx.random.bytes(16)) };
    if (!bookSchema.is(next) || !(await synced(scope)) || !live(scope)) return false;
    const bot = snapshot().activeBot.id;
    const switched = book.current !== read(scope).current;
    await ctx.data.write("demos/bots", scope, { kind: "learning", bot, state: JSON.stringify(next) });
    if (!live(scope)) return false;
    books.set(scope, next);
    notify(switched);
    return true;
  }

  type Result = ActionOutcome<{ readonly saved: boolean }>;
  function change(action: LearningAction): Promise<Result> {
    const scope = key(snapshot());
    return serialize<Result>(async () => {
      const before = snapshot().learning;
      if (!live(scope) || !before || before.bot !== action.bot || before.revision !== action.revision || !(await synced(scope)))
        return writeConflict();
      const current = snapshot().learning;
      if (!current || current.revision !== action.revision) return writeConflict();
      const book = read(scope);
      const next = revise(book, action, hexId(ctx.random.bytes(12)));
      if (!next) return writeConflict();
      if (next !== book && !(await save(scope, next))) return writeConflict();
      return { ok: true, data: { saved: true } };
    }).catch(() => ({ ok: false, error: { code: "unavailable", retryable: true, messageKey: "Could not update learning." } }));
  }

  function linkTask(id: string, job: string): Promise<void> {
    const scope = key(snapshot());
    return serialize(async () => {
      const book = read(scope);
      const item = book.areas.find((x) => x.id === id);
      if (item && !item.jobs.includes(job)) await save(scope, changed(book, { ...item, jobs: add(item.jobs, job).slice(-50) }));
    });
  }

  function observed(task: DemosTaskDetail): void {
    const snap = snapshot();
    const scope = key(snap);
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
    change,
    linkTask,
    observed,
    current: (city: string, owner: string, bot: string): string | undefined => read(keyFor(city, owner, bot)).current || undefined,
  };
}
