import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PersonStore, Stat } from "@pol/host";
import { decode, type Header, type ValueMap } from "@pol/zu";
import type { Carried } from "./carry.ts";
import type { Left, LeftOut } from "./convert.ts";
import type { Line, Withheld } from "./corpus.ts";
import type { DidFiles, LinkRefusal } from "./records.ts";
import { isId } from "./v02.ts";

export function urgency(type: string): number {
  if (type.startsWith("tape/")) return 0;
  if (type.startsWith("arc/")) return 1;
  if (type === "site/card") return 3;
  if (type.startsWith("ev/")) return type === "ev/event" ? 5 : 4;
  return 2;
}

export const NAME_TYPE = "garden/name";
export const DEFAULT_TYPE = "app/default";
export type Word = Stat | "same";
export const BATCH = 200;
const RETRIES = 3;
const RETRY_MS = 500;

export async function whileBusy<T>(
  items: readonly T[],
  keep: (items: readonly T[]) => Promise<Word[]>,
  pause: (attempt: number) => Promise<void> = (n) => new Promise((r) => setTimeout(r, RETRY_MS * n)),
): Promise<Word[]> {
  const words = await keep(items);
  for (let attempt = 1; attempt <= RETRIES && words.includes("busy"); attempt++) {
    await pause(attempt);
    const again = words.flatMap((w, i) => (w === "busy" ? [i] : []));
    const got = await keep(again.map((i) => items[i] as T));
    again.forEach((i, n) => {
      words[i] = got[n] ?? "busy";
    });
  }
  return words;
}

export interface Report {
  at: number;
  records: number;
  refused: { tag: string; verdict: string; start: string }[];
  withheld: Record<Withheld, number>;
  itemVerdicts: boolean;
  leftOut: Record<LeftOut, number>;
  left: (Omit<Left, "from"> & { id: string })[];
  archived: { signed: number; same: number; failed: number };
  files: { stored: number; held: number; failed: number; missing: number };
  roster: "signed" | "same" | "failed";
  name: "signed" | "kept" | "none";
  as: {
    signed: number;
    same: number;
    failed: number;
    stale: number;
    byType: Record<string, number>;
    listed: number;
    listedKnown: boolean;
    old: { removed: number; gone: number; carried: number; failed: number };
    ms: number;
  };
  defaults: string[];
  defaultsSkipped: string[];
  defaultsNone: string[];
  defaultsKnown: boolean;
  prepared: { read: number; carried: number; ownFirst: string[]; kept: number; refused: number };
  serviceKeys: Record<string, Carried> | null;
  solaLogin: Carried | null;
  cityNotCarried: string[];
  skips: { deleted: number; skipped: number; series: number; signed: number; same: number; failed: number; known: boolean };
  takenOver: { signed: number; same: number; failed: number };
  people: {
    id: string;
    roles: readonly string[];
    did: string | null;
    refused?: LinkRefusal;
    convert: number;
    waiting: number;
    office: number;
  }[];
}

const DROPPED_FILE = "dropped.jsonl";
export const SEALED_OWN: ReadonlySet<string> = new Set(["id/sealed"]);
const HEX64 = /^[0-9a-f]{64}$/;

export function readKeep(dir: string): Line[] {
  const lines: Line[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".jsonl") || file === DROPPED_FILE) continue;
    const path = join(dir, file);
    if (!statSync(path).isFile()) continue;
    const tag = decodeURIComponent(file.slice(0, -".jsonl".length));
    for (const raw of readFileSync(path, "utf8").split("\n")) if (raw.trim() !== "") lines.push({ tag, raw });
  }
  return lines;
}

export function readDropped(dir: string): Set<string> {
  const path = join(dir, DROPPED_FILE);
  if (!existsSync(path) || !statSync(path).isFile()) return new Set();
  return new Set(
    readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => HEX64.test(line)),
  );
}

const SCID_FILE = /^([1-9A-HJ-NP-Za-km-z]{46})\.(witness\.json|log\.jsonl)$/;

export function readDidFiles(dir: string): DidFiles {
  const witness = new Map<string, unknown>();
  const logs: unknown[] = [];
  const did = join(dir, "did");
  let names: string[] = [];
  try {
    names = readdirSync(did).sort();
  } catch {
    return { witness, logs };
  }
  for (const name of names) {
    const m = SCID_FILE.exec(name);
    if (!m) continue;
    const path = join(did, name);
    try {
      if (!statSync(path).isFile()) continue;
      const text = readFileSync(path, "utf8");
      if (m[2] === "witness.json") witness.set(m[1] as string, JSON.parse(text));
      else
        logs.push(
          text
            .split("\n")
            .filter((l) => l.trim() !== "")
            .map((l): unknown => JSON.parse(l)),
        );
    } catch {}
  }
  return { witness, logs };
}

export function keptFile(dir: string, hash: string): number | undefined {
  if (!isId(hash)) return undefined;
  const path = join(dir, "files", hash);
  try {
    const st = statSync(path);
    return st.isFile() ? st.size : undefined;
  } catch {
    return undefined;
  }
}

export const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

export const SITE_FILE_TYPES: ReadonlySet<string> = new Set(["site/index", "site/card", "pod/show", "pod/episode"]);

export function sitesFile(dir: string, author: string, hash: string): number | undefined {
  if (!/^[0-9a-f]{64}$/.test(hash) || !/^[0-9a-f]{64}$/.test(author)) return undefined;
  const path = join(dir, "sites", author.slice(0, 16), hash);
  try {
    const st = statSync(path);
    return st.isFile() ? st.size : undefined;
  } catch {
    return undefined;
  }
}

export function bodyAt(store: PersonStore | undefined, header: Header): ValueMap | undefined {
  if (!store || header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array)
    ? (value as ValueMap)
    : undefined;
}
