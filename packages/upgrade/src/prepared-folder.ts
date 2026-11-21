// The folder of V0.2's prepared gardens, read on the host (prepared.ts says what they are).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isMap, type Prepared, preparedOf } from "./prepared.ts";

const HEX64 = /^[0-9a-f]{64}$/;
/** V0.2 read no manifest larger than this (prepared_gardens.py MAX_BYTES). */
const MAX_BYTES = 900 * 1024;

/** What a folder of manifests holds. */
export interface PreparedFolder {
  /** The published ones. */
  readonly gardens: Prepared[];
  /** Each manifest that read as its owner's, published or not, by owner: the file's text, to keep. */
  readonly files: Map<string, string>;
  /** Files V0.2 would not have read. */
  readonly refused: number;
}

/** The prepared gardens in a folder; what V0.2 would not have read is left out, and counted. */
export function readPrepared(dir: string): PreparedFolder {
  const gardens: Prepared[] = [];
  const files = new Map<string, string>();
  let refused = 0;
  if (dir === "") return { gardens, files, refused };
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const path = join(dir, file);
    try {
      const info = statSync(path);
      if (!info.isFile() || info.size > MAX_BYTES) throw new Error("not a manifest");
      const text = readFileSync(path, "utf8");
      const m = JSON.parse(text) as unknown;
      const owner = file.slice(0, -".json".length);
      if (!isMap(m) || !HEX64.test(owner) || m.owner !== owner) throw new Error("not this owner's");
      if (typeof m.title !== "string" || m.title.trim() === "" || typeof m.html !== "string" || !isMap(m.site))
        throw new Error("incomplete");
      files.set(owner, text);
      // An operator's page not published was never shown; it is kept all the same.
      const garden = isMap(m.publication) ? preparedOf(owner, m, info.mtimeMs) : undefined;
      if (garden) gardens.push(garden);
    } catch {
      refused++;
    }
  }
  return { gardens, files, refused };
}
