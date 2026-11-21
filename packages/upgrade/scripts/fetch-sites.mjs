// Fills KEEP/sites/<id16>/<sha-256> from a V0.2 site: the files of people's
// sites and cards that the city's reading names (README.md「花园」), for a
// copy of V0.2's data made without them (RUNBOOK.md copies only the records,
// files/ and did/; the public dry run has none).
//
//   node packages/upgrade/scripts/fetch-sites.mjs --origin <https://V0.2 site> --keep <KEEP> [--pause <ms>]
//
// It reads the site/tree and site/card records in KEEP/*.jsonl and, for each
// file a version or a card names, GETs /sites/<id16>/<sha-256>, which V0.2
// gives any visitor. A file already there, and one whose bytes do not hash to
// its name, are not written. It prints counts, never content.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const AGENT = "pol-upgrade-site-files";
const HEX = /^[0-9a-f]{64}$/;

/** Every file V0.2's site/tree and site/card records in `keep` name: [owner's id, sha-256]. */
export function siteFiles(keep) {
  const want = new Map();
  const add = (owner, hash) => {
    if (typeof owner === "string" && HEX.test(owner) && typeof hash === "string" && HEX.test(hash))
      want.set(`${owner.slice(0, 16)}/${hash}`, { owner, hash });
  };
  const media = (owner, value) => {
    if (Array.isArray(value)) for (const x of value) media(owner, x);
    else if (value && typeof value === "object")
      for (const [k, x] of Object.entries(value)) {
        if ((k === "media" || k === "orig") && typeof x === "string") add(owner, x);
        else media(owner, x);
      }
  };
  for (const file of readdirSync(keep).filter((f) => f.endsWith(".jsonl"))) {
    for (const line of readFileSync(join(keep, file), "utf8").split("\n")) {
      if (!line.includes('"site/tree"') && !line.includes('"site/card"')) continue;
      let e;
      try {
        e = JSON.parse(line).e;
      } catch {
        continue;
      }
      const body = e?.body;
      if (!body || typeof body !== "object") continue;
      if (e.type === "site/tree") {
        for (const f of Object.values(body.files ?? {})) add(e.by, f?.hash);
        media(e.by, body.site);
      }
      if (e.type === "site/card") add(e.by, body.avatar?.file?.hash);
    }
  }
  return [...want.values()];
}

export async function fetchSites({
  origin,
  keep,
  pause = 200,
  fetch: get = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const base = origin.replace(/\/+$/, "");
  const counts = { named: 0, had: 0, fetched: 0, missing: 0, mismatched: 0, failed: 0, bytes: 0 };
  const files = siteFiles(keep);
  counts.named = files.length;
  for (const { owner, hash } of files) {
    const dir = join(keep, "sites", owner.slice(0, 16));
    const path = join(dir, hash);
    if (existsSync(path)) {
      counts.had++;
      continue;
    }
    let res;
    try {
      res = await get(`${base}/sites/${owner.slice(0, 16)}/${hash}`, { headers: { "user-agent": AGENT } });
    } catch {
      counts.failed++;
      continue;
    }
    if (res.status === 404) {
      counts.missing++;
      continue;
    }
    if (!res.ok) {
      counts.failed++;
      continue;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== hash) {
      counts.mismatched++;
      continue;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${path}.part`, bytes);
    renameSync(`${path}.part`, path);
    counts.fetched++;
    counts.bytes += bytes.length;
    await sleep(pause);
  }
  return counts;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({ options: { origin: { type: "string" }, keep: { type: "string" }, pause: { type: "string" } } });
  if (!values.origin || !values.keep) {
    console.error("usage: fetch-sites.mjs --origin <https://V0.2 site> --keep <KEEP> [--pause <ms>]");
    process.exit(2);
  }
  const counts = await fetchSites({ origin: values.origin, keep: resolve(values.keep), pause: Number(values.pause ?? 200) });
  console.log(JSON.stringify(counts));
  if (counts.failed > 0 || counts.mismatched > 0) process.exit(1);
}
