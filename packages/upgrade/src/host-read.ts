// Host-side V0.2 KEEP/DROP/DID file readers, urgency ordering, busy retry, and report types.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PersonStore, Stat } from "@pol/host";
import { decode, type Header, type ValueMap } from "@pol/zu";
import type { Carried } from "./carry.ts";
import type { Left, LeftOut } from "./convert.ts";
import type { Line, Withheld } from "./corpus.ts";
import type { DidFiles, LinkRefusal } from "./records.ts";
import { isId } from "./v02.ts";

/**
 * The order the city's readings are signed in, first to last: recordings, the archive, the rest, names, the events'
 * other records, the events. The sort is stable, so within a kind the order of the conversion stays.
 */
export function urgency(type: string): number {
  if (type.startsWith("tape/")) return 0;
  if (type.startsWith("arc/")) return 1;
  if (type === "site/card") return 3;
  if (type.startsWith("ev/")) return type === "ev/event" ? 5 : 4;
  return 2;
}

/** The record a person takes a name with (packages/garden host.ts NAME_TYPE): the reading holds V0.2's short names in its shape. */
export const NAME_TYPE = "garden/name";
/** A default install in the city's workshop (packages/device market.ts DEFAULT_TYPE): by the city, at the path of the app's ID. */
export const DEFAULT_TYPE = "app/default";
/** The host's word for a record, or "same": its path holds this body already. */
export type Word = Stat | "same";
/** Records delivered to the host in one go. */
export const BATCH = 200;
/** How often, and after how long (times the attempt), a record the host was too busy to take is offered again in one run. */
const RETRIES = 3;
const RETRY_MS = 500;

/**
 * Keeps items with `keep`, then offers again those the host answered "busy"
 * for (the city's keys could not be read just then: a dropped connection to
 * the directory, say), a few times, before the run gives up on them; the next
 * start tries again in any case. Answers each item's last word.
 */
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

/** What one run did, in counts; written to <data>/upgrade/report.json. */
export interface Report {
  at: number;
  records: number;
  refused: { tag: string; verdict: string; start: string }[];
  withheld: Record<Withheld, number>;
  /** Whether the roster carried V0.2's own verdict on each archive item; without it some items are undecided. */
  itemVerdicts: boolean;
  /** Archive items not signed again by their authors, by reason, and each of them. */
  leftOut: Record<LeftOut, number>;
  left: (Omit<Left, "from"> & { id: string })[];
  archived: { signed: number; same: number; failed: number };
  /** `missing`: a site's or a card's file V0.2's KEEP/sites does not hold (shown as no picture, no page). */
  files: { stored: number; held: number; failed: number; missing: number };
  roster: "signed" | "same" | "failed";
  name: "signed" | "kept" | "none";
  /**
   * The city's reading of its archive (v02-<class>/<kind>): entries signed
   * now, already there, not kept; held from an earlier run that this one did
   * not compute (left as they are); by the V0.3 type they stand for; how many
   * events V0.2's calendar showed, and whether the roster said (without it
   * every event is unlisted).
   */
  as: {
    signed: number;
    same: number;
    failed: number;
    stale: number;
    byType: Record<string, number>;
    listed: number;
    listedKnown: boolean;
    /**
     * The entries of the types readings had before zumind 0165 (v02-<class>/<kind>, and v02/as before zumind 0159),
     * for a city imported then: removed
     * in this run; removed before it; of those removed in this run, the ones it did not compute, signed again as
     * they were under their new type first (they count in `stale`); still standing, because their reading under its
     * new type or their removal was not kept (the next run tries again). All 0 for a city imported since.
     */
    old: { removed: number; gone: number; carried: number; failed: number };
    /** How long the pass took, in milliseconds. */
    ms: number;
  };
  /** The V0.2 apps signed (or already) as the city's default installs, by name; V0.2 defaults with no V0.3 app; whether the roster said. */
  defaults: string[];
  /** Of those, the ones at whose path someone else has set a default install: left to them. */
  defaultsSkipped: string[];
  defaultsNone: string[];
  defaultsKnown: boolean;
  /**
   * V0.2's prepared gardens (prepared.ts): published ones read, ones carried as the person's garden, the owners whose
   * own garden came after theirs (not carried, as V0.2 did not show them), manifests kept in the host's data
   * (upgrade/prepared/, published or not), files that did not read.
   */
  prepared: { read: number; carried: number; ownFirst: string[]; kept: number; refused: number };
  /**
   * The city's own provider keys from V0.2 (carry.ts), by the name the host keeps each under (ai, stt, and openrouter
   * and justoneapi, which no service reads yet): carried, kept (the host held another) or none (V0.2 had none). Null
   * when the row's `keys` is empty. Never a key.
   */
  serviceKeys: Record<string, Carried> | null;
  /** The city's Social Layer login from V0.2 (carry.ts): carried or kept; null when the row's `sola` is empty. Never the token. */
  solaLogin: Carried | null;
  /** What V0.2's city said about itself that V0.3 has no place for (pol/city carries a name, description and logo). */
  cityNotCarried: string[];
  /**
   * The city's own sola/skip for each Social Layer event V0.2's reviewers deleted or skipped (convert-sola.ts
   * citySkips): how many of each, how many stop a series, what became of them, and whether the roster said which
   * Social Layer records V0.2 counted (without it every V0.2 skip counts).
   */
  skips: { deleted: number; skipped: number; series: number; signed: number; same: number; failed: number; known: boolean };
  /** Each person on the roster or with public records; worked out again as people link, join and sign (records/kept). */
  people: {
    id: string;
    roles: readonly string[];
    did: string | null;
    /** Why the person's v02/from does not hold, when they sent one and none holds. */
    refused?: LinkRefusal;
    convert: number;
    waiting: number;
    /**
     * Of `convert`, the grants and follows (convert-sola.ts BY_OFFICE) not yet signed while the person was a curator
     * or coordinator, nor settled by a word made in V0.3: their device signs them once the city gives them such an
     * office back. Above 0 for good: they have not come back to that office.
     */
    office: number;
  }[];
}

/**
 * V0.2's list of what was deleted from the archive (KEEP/dropped.jsonl): one id a line, kept so that what was
 * deleted is not taken again from whoever posts it back. It is no tag file.
 */
const DROPPED_FILE = "dropped.jsonl";
/** What a person sealed for themself in V0.2: given to their own device (recordsOf), opened there (sealed-v02.ts). */
export const SEALED_OWN: ReadonlySet<string> = new Set(["id/sealed"]);
const HEX64 = /^[0-9a-f]{64}$/;

/** Every line of V0.2's tag files, and nothing else in the folder. */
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

/** The ids of the records V0.2 deleted from the archive (DROPPED_FILE); empty when there is no such file. */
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

/**
 * What V0.2's server kept for did:webvh beside the tag files: each SCID's
 * witness proofs and the logs a watcher stored. Only files named for a SCID
 * are opened (KEEP/did also holds the server's keys).
 */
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
    } catch {
      // A file cut short or not JSON gives no evidence; the logs it would have backed are refused.
    }
  }
  return { witness, logs };
}

/** The size of KEEP/files/<hash>, when V0.2 kept such a file. */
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

/** The kinds of the city's reading whose files V0.2 kept under KEEP/sites: a site, a card, a podcast. */
export const SITE_FILE_TYPES: ReadonlySet<string> = new Set(["site/index", "site/card", "pod/show", "pod/episode"]);

/** The size of KEEP/sites/<id16>/<hash>: a file of a person's site or card, where V0.2 kept it. */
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
