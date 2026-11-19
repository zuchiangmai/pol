// Reads a V0.2 city's PUBLIC records the way a visitor's page does, and lays
// them out as V0.2's server keeps them, so export-roster.mjs and the host's
// import read them as they read a copy of V0.2's data directory (RUNBOOK.md
// 「上线前：用公开记录空跑一遍」):
//
//   <out>/<tag>.jsonl                one record per line (server/state.py `save`)
//   <out>/did/<SCID>.log.jsonl       a person's did:webvh log
//   <out>/did/<SCID>.witness.json    its witness proofs
//
//   node packages/upgrade/scripts/fetch-public.mjs --origin <https://V0.2 site> --out <new empty dir> [--pause <ms>]
//
// GET only, and only what V0.2 gives any visitor: /hub/_door (which city the
// site is), /hub/<tag>?since=<n>&wait=0 page by page (the city's tag, the
// events board, and each event's own tag), /u/<16 hex>/did.jsonl and
// /u/<16 hex>/did-witness.json for each person who published a did:webvh
// log. Nothing is sent but the tag and a sequence number. A pause between
// requests (default 300 ms); a dropped line is asked again, a few times,
// later each time. It prints counts and record types, never content.
//
// What this cannot see: records V0.2 keeps back from visitors (private,
// sealed, held), the files V0.2 stores, and the server's own keys.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
// V0.2's own rule for a record's id, as this package reads it.
import { fingerprint } from "../src/v02.ts";

const AGENT = "pol-upgrade-public-copy";
/** The most pages read of one tag (V0.2 pages its tags; a city's tag is a few dozen pages). */
const PAGES_MAX = 400;
const ATTEMPTS = 5;

/**
 * Copies a V0.2 site's public records into `out`. `fetch`, `sleep` and
 * `retryMs` are for tests; `log` hears one line per stage.
 */
export async function fetchPublic({
  origin,
  out,
  pause = 300,
  retryMs = 2_000,
  fetch: get = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const base = origin.replace(/\/+$/, "");
  let requests = 0;

  /** GETs a path; undefined on 404; the line dropping or timing out is tried again, later each time. */
  async function ask(path, raw = false) {
    await sleep(pause);
    requests++;
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await get(base + path, { method: "GET", headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(40_000) });
        if (res.status === 404) return undefined;
        if (!res.ok) throw Object.assign(new Error(`${path.split("?")[0]} answered ${res.status}`), { status: res.status });
        return raw ? new Uint8Array(await res.arrayBuffer()) : await res.json();
      } catch (err) {
        // An answer that is not 2xx or 404 is the site's word: not asked again.
        if (err?.status !== undefined || attempt >= ATTEMPTS) throw err;
        await sleep(retryMs * attempt);
      }
    }
  }

  /** Every record the site gives a visitor on one tag, and how many it said it holds back. */
  async function tagAll(tag) {
    const recs = [];
    let since = 0;
    let held = 0;
    for (let pages = 0; pages < PAGES_MAX; pages++) {
      const got = await ask(`/hub/${encodeURIComponent(tag).replace(/%3A/g, ":")}?since=${since}&wait=0`);
      if (got === undefined) break;
      recs.push(...(Array.isArray(got.recs) ? got.recs : []));
      held += (Array.isArray(got.hid) ? got.hid.length : 0) + (Array.isArray(got.held) ? got.held.length : 0);
      const n = typeof got.n === "number" ? got.n : 0;
      if (!got.more || n <= since) break;
      since = n;
    }
    return { recs, held };
  }

  const door = await ask("/hub/_door");
  const city = door?.home?.id;
  if (typeof city !== "string" || !/^[0-9a-f]{64}$/.test(city)) throw new Error("the site's door names no city");
  mkdirSync(join(out, "did"), { recursive: true });
  const tags = [`polis:${city.slice(0, 16)}`, "ev:board"];
  const seen = new Set();
  const byType = {};
  const people = new Set();
  let lines = 0;
  let heldBack = 0;
  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i];
    const { recs, held } = await tagAll(tag);
    heldBack += held;
    if (recs.length === 0) continue;
    const text = [];
    for (const rec of recs) {
      // As server/state.py writes a line (the separators of json.dumps(…, separators=(",", ":")), its characters as they are).
      text.push(JSON.stringify(rec));
      const e = rec !== null && typeof rec === "object" ? rec.e : undefined;
      if (e === null || typeof e !== "object") continue;
      const id = fingerprint(e);
      if (!seen.has(id)) {
        seen.add(id);
        byType[e.type] = (byType[e.type] ?? 0) + 1;
      }
      if (e.type === "ev/event" && !tags.includes(`ev:${id.slice(0, 16)}`)) tags.push(`ev:${id.slice(0, 16)}`);
      if (e.type === "id/did" && typeof e.by === "string" && /^[0-9a-f]{64}$/.test(e.by)) people.add(e.by);
    }
    writeFileSync(join(out, `${encodeURIComponent(tag)}.jsonl`), `${text.join("\n")}\n`);
    lines += recs.length;
  }

  let didLogs = 0;
  for (const who of [...people].sort()) {
    const log = await ask(`/u/${who.slice(0, 16)}/did.jsonl`, true);
    if (!log) continue;
    let scid = "";
    try {
      scid = JSON.parse(new TextDecoder().decode(log).split("\n", 1)[0])?.parameters?.scid ?? "";
    } catch {
      continue;
    }
    // A SCID names the files (host.ts readDidFiles takes only 46 base58 characters).
    if (!/^[1-9A-HJ-NP-Za-km-z]{46}$/.test(scid)) continue;
    writeFileSync(join(out, "did", `${scid}.log.jsonl`), log);
    didLogs++;
    const witness = await ask(`/u/${who.slice(0, 16)}/did-witness.json`, true);
    if (witness) writeFileSync(join(out, "did", `${scid}.witness.json`), witness);
  }

  const members = door?.home?.members;
  return {
    requests,
    tags: tags.length,
    lines,
    distinct: seen.size,
    heldBack,
    ...(typeof members === "number" ? { members } : Array.isArray(members) ? { members: members.length } : {}),
    didLogs,
    byType: Object.fromEntries(Object.entries(byType).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}

async function main() {
  const { values: args } = parseArgs({ options: { origin: { type: "string" }, out: { type: "string" }, pause: { type: "string" } } });
  if (!args.origin || !args.out) {
    console.error("usage: node fetch-public.mjs --origin <https://V0.2 site> --out <new empty dir> [--pause <ms>]");
    process.exit(2);
  }
  const out = resolve(args.out);
  if (existsSync(out) && readdirSync(out).length > 0) {
    console.error(`fetch-public: ${out} is not empty; give a new directory`);
    process.exit(2);
  }
  const pause = args.pause === undefined ? 300 : Number(args.pause);
  if (!Number.isInteger(pause) || pause < 0) {
    console.error("fetch-public: --pause is whole milliseconds");
    process.exit(2);
  }
  const counts = await fetchPublic({ origin: args.origin, out, pause });
  console.log(JSON.stringify({ ...counts, out }, null, 1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`fetch-public: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
