import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isMap, type Prepared, preparedOf } from "./prepared.ts";

const HEX64 = /^[0-9a-f]{64}$/;
const MAX_BYTES = 900 * 1024;

interface PreparedFolder {
  readonly gardens: Prepared[];
  readonly files: Map<string, string>;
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
      const m: unknown = JSON.parse(text);
      const owner = file.slice(0, -".json".length);
      if (!isMap(m) || !HEX64.test(owner) || m.owner !== owner) throw new Error("not this owner's");
      if (typeof m.title !== "string" || m.title.trim() === "" || typeof m.html !== "string" || !isMap(m.site))
        throw new Error("incomplete");
      files.set(owner, text);
      const garden = isMap(m.publication) ? preparedOf(owner, m, info.mtimeMs) : undefined;
      if (garden) gardens.push(garden);
    } catch {
      refused++;
    }
  }
  return { gardens, files, refused };
}
