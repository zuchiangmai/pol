import { defineTable, s } from "@pol/app-kit";
import MiniSearch from "minisearch";

export const PROFILE_MAX_CHARS = 2000;
export const NOTE_MAX_CHARS = 2000;
export const ATTACH_NOTES_MAX = 20;
const MEMORY_CATEGORIES = ["general", "writing", "events", "personal-sensitive"] as const;

export type MemoryShelf = "profile" | "note";

export interface MemoryEdit {
  readonly entry: string;
  readonly shelf: MemoryShelf;
  readonly category: string;
  readonly text: string;
  readonly autoAttach: boolean;
  readonly version: number;
  readonly updatedAt: number;
  readonly edit: string;
}

export const PersonalMemoryTable = defineTable({
  type: "demos/memory",
  reach: "self",
  schema: s.object({
    entry: s.string(80),
    shelf: s.oneOf("profile", "note"),
    category: s.string(32),
    text: s.string(NOTE_MAX_CHARS),
    autoAttach: s.boolean(),
    version: s.int(),
    updatedAt: s.int(),
    edit: s.string(40),
  }),
});

export interface MemoryEntry {
  readonly id: string;
  readonly shelf: MemoryShelf;
  readonly category: string;
  readonly text: string;
  readonly autoAttach: boolean;
  readonly version: number;
  readonly updatedAt: number;
  readonly edit: string;
}

export interface MemoryConflict {
  readonly id: string;
  readonly edit: string;
  readonly category: string;
  readonly text: string;
  readonly autoAttach: boolean;
  readonly updatedAt: number;
}

interface PersonalMemoryDoc {
  readonly schemaVersion: 1;
  readonly profileEntries: readonly MemoryEntry[];
  readonly coldNotes: readonly MemoryEntry[];
  readonly conflicts: readonly MemoryConflict[];
}

interface FoldedMemory {
  readonly doc: PersonalMemoryDoc;
  readonly keysOf: ReadonlyMap<string, readonly string[]>;
  readonly versionOf: ReadonlyMap<string, number>;
}

export const editKey = (entry: string, version: number, edit: string): string => `${entry}@${version}.${edit}`;

const newer = (a: MemoryEdit, b: MemoryEdit) => b.updatedAt - a.updatedAt || (a.edit < b.edit ? 1 : a.edit > b.edit ? -1 : 0);

const sameContent = (a: MemoryEdit, b: MemoryEdit) =>
  a.text === b.text && a.category === b.category && a.autoAttach === b.autoAttach && a.shelf === b.shelf;

export function foldMemory(rows: readonly { readonly key: string; readonly body: MemoryEdit }[]): FoldedMemory {
  const groups = new Map<string, { key: string; body: MemoryEdit }[]>();
  for (const row of rows) {
    const list = groups.get(row.body.entry) ?? [];
    list.push(row);
    groups.set(row.body.entry, list);
  }
  const profileEntries: MemoryEntry[] = [];
  const coldNotes: MemoryEntry[] = [];
  const conflicts: MemoryConflict[] = [];
  const keysOf = new Map<string, readonly string[]>();
  const versionOf = new Map<string, number>();
  for (const [id, list] of groups) {
    keysOf.set(
      id,
      list.map((row) => row.key),
    );
    const top = Math.max(...list.map((row) => row.body.version));
    versionOf.set(id, top);
    const [winner, ...rest] = list
      .filter((row) => row.body.version === top)
      .map((row) => row.body)
      .sort(newer);
    if (!winner) continue;
    const entry: MemoryEntry = {
      id,
      shelf: winner.shelf,
      category: winner.category,
      text: winner.text,
      autoAttach: winner.autoAttach,
      version: top,
      updatedAt: winner.updatedAt,
      edit: winner.edit,
    };
    (entry.shelf === "profile" ? profileEntries : coldNotes).push(entry);
    for (const other of rest) {
      if (sameContent(other, winner) || conflicts.some((c) => c.id === id && c.text === other.text && c.category === other.category))
        continue;
      conflicts.push({
        id,
        edit: other.edit,
        category: other.category,
        text: other.text,
        autoAttach: other.autoAttach,
        updatedAt: other.updatedAt,
      });
    }
  }
  profileEntries.sort((a, b) => categoryRank(a.category) - categoryRank(b.category) || a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1));
  coldNotes.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  return { doc: { schemaVersion: 1, profileEntries, coldNotes, conflicts }, keysOf, versionOf };
}

function categoryRank(category: string): number {
  const at = (MEMORY_CATEGORIES as readonly string[]).indexOf(category);
  return at < 0 ? MEMORY_CATEGORIES.length : at;
}

export const hotChars = (entries: readonly MemoryEntry[]): number => entries.reduce((sum, entry) => sum + entry.text.length, 0);

interface AttachPlan {
  readonly entries: readonly MemoryEntry[];
  readonly profile?: string;
}

export function attachPlan(entries: readonly MemoryEntry[], category: string, removed: ReadonlySet<string>): AttachPlan {
  const order = category === "general" ? ["general"] : ["general", category];
  const picked: MemoryEntry[] = [];
  const lines: string[] = [];
  let used = 0;
  for (const group of order) {
    const members = entries.filter((entry) => entry.autoAttach && entry.category === group && !removed.has(entry.id));
    let header = `${group}:`;
    for (const entry of members) {
      const line = `- ${entry.text.replace(/\s*\n\s*/g, " ")}`;
      const cost = (header ? header.length + 1 : 0) + line.length + (lines.length > 0 ? 1 : 0);
      if (used + cost > PROFILE_MAX_CHARS) continue;
      if (header) lines.push(header);
      lines.push(line);
      used += cost;
      header = "";
      picked.push(entry);
    }
  }
  return picked.length > 0 ? { entries: picked, profile: lines.join("\n") } : { entries: [] };
}

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/u;

export function memoryTerms(text: string): string[] {
  const out: string[] = [];
  for (const run of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let word = "";
    let han: string[] = [];
    const flush = () => {
      if (word) out.push(word);
      word = "";
      for (let i = 0; i < han.length; i++) {
        out.push(han[i] ?? "");
        if (i + 1 < han.length) out.push(`${han[i]}${han[i + 1]}`);
      }
      han = [];
    };
    for (const char of run) {
      if (CJK.test(char)) {
        if (word) {
          out.push(word);
          word = "";
        }
        han.push(char);
      } else {
        if (han.length > 0) flush();
        word += char;
      }
    }
    flush();
  }
  return out;
}

export interface NoteHit {
  readonly note: MemoryEntry;
  readonly score: number;
}

export class NoteIndex {
  private readonly mini: MiniSearch<MemoryEntry>;
  private readonly byId: ReadonlyMap<string, MemoryEntry>;

  constructor(notes: readonly MemoryEntry[]) {
    this.byId = new Map(notes.map((note) => [note.id, note]));
    this.mini = new MiniSearch<MemoryEntry>({
      fields: ["text", "category"],
      tokenize: memoryTerms,
      processTerm: (term) => term,
      searchOptions: {
        combineWith: "OR",
        prefix: (term) => !CJK.test(term),
        fuzzy: (term) => (!CJK.test(term) && term.length > 4 ? 0.2 : false),
        boost: { text: 2 },
      },
    });
    this.mini.addAll(notes);
  }

  search(query: string, limit = 8): NoteHit[] {
    if (!query.trim()) return [];
    const hits: NoteHit[] = [];
    for (const hit of this.mini.search(query)) {
      const note = this.byId.get(String(hit.id));
      if (note) hits.push({ note, score: hit.score });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}
