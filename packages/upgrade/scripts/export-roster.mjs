// Exports the roster snapshot of a V0.2 city (README.md "名册快照"), with
// V0.2's OWN code: run it on the operator's machine, against a sibian-os
// checkout and a copy of V0.2's data directory.
//
//   node export-roster.mjs --v02 <sibian-os checkout> --keep <V0.2 data dir> --out roster.json [--city <id>]
//
// It reads KEEP/*.jsonl only, never writes there, and opens no other file in
// it. Every record goes through V0.2's own facts (src/kernel/facts-core.js:
// its signature, its author's key, did:webvh logs and receipts), in V0.2's
// causal order, as a V0.2 page would hold them; then:
//   members, roles  src/lib/polis.js cities(): c.members; coordinator is
//                   stewardsOf(c), curator c.curators, inviter c.inviters
//   items           src/lib/arc.js archive(): each archive item's state as
//                   V0.2 shows it (open, hide or drop: only marks from those
//                   V0.2's `markable` allows count) and whether it is private
//   trashed         src/lib/ev.js events(): the city's events deleted with
//                   polis/trash, which V0.2 shows nowhere
// Without --city, the data must hold exactly one city.
//
// The output is the file the host's `upgrade` row reads as `roster`.

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: { v02: { type: "string" }, keep: { type: "string" }, out: { type: "string" }, city: { type: "string" } },
});
if (!args.v02 || !args.keep || !args.out) {
  console.error("usage: node export-roster.mjs --v02 <sibian-os checkout> --keep <V0.2 data dir> --out roster.json [--city <id>]");
  process.exit(2);
}
const src = join(resolve(args.v02), "src");
const keep = resolve(args.keep);
const out = resolve(args.out);
if (out.startsWith(`${keep}/`)) {
  console.error("export-roster: --out is inside V0.2's data directory, which this script only reads");
  process.exit(2);
}

const { Facts } = await import(join(src, "kernel", "facts-core.js"));
const { cities, stewardsOf } = await import(join(src, "lib", "polis.js"));
const { archive } = await import(join(src, "lib", "arc.js"));
const { events } = await import(join(src, "lib", "ev.js"));

// Every line of the tag files, each record once (the same record is kept under several tags).
const recs = [];
let lines = 0;
let unreadable = 0;
for (const name of readdirSync(keep).sort()) {
  if (!name.endsWith(".jsonl") || !statSync(join(keep, name)).isFile()) continue;
  for (const raw of readFileSync(join(keep, name), "utf8").split("\n")) {
    if (raw.trim() === "") continue;
    lines++;
    try {
      recs.push(JSON.parse(raw));
    } catch {
      unreadable++;
    }
  }
}
const facts = new Facts();
const merged = await facts.merge(recs);
// As V0.2's relay reads facts (src/services/relay/index.js `rows`).
const rows = (list) =>
  list.map(([id, rec]) => ({ id, type: rec.e.type, by: rec.e.by ?? id, links: rec.e.links, body: rec.e.body, at: rec.e.at }));
const query = (type) => rows(facts.query(type));

const all = cities(query);
let id = args.city;
if (id === undefined) {
  if (all.size !== 1) {
    console.error(`export-roster: the data holds ${all.size} cities; name one with --city:`);
    for (const c of all.values()) console.error(`  ${c.id}  ${c.name ?? ""}`);
    process.exit(1);
  }
  id = [...all.keys()][0];
}
const c = all.get(id);
if (!c) {
  console.error(`export-roster: no city ${id} in the data`);
  process.exit(1);
}
const stewards = new Set(stewardsOf(c));
const roles = (who) => [
  ...(stewards.has(who) ? ["coordinator"] : []),
  ...(c.curators.has(who) ? ["curator"] : []),
  ...(c.inviters.has(who) ? ["inviter"] : []),
];
const blocks = archive(query, { cities: all }).blocks;
// The city's events V0.2 deleted (polis/trash, the latest by someone who could review then): V0.2 shows them nowhere.
const trashed = [...events(query, { cities: all, trashed: true }).values()]
  .filter((e) => e.trash && e.polis === id)
  .map((e) => e.id)
  .sort();
const roster = {
  type: "sibian-os/roster",
  v: 1,
  city: id,
  at: Date.now(),
  members: [...c.members].sort().map((who) => ({ id: who, roles: roles(who) })),
  items: [...blocks.values()]
    .map((b) => ({ id: b.id, state: b.state, private: b.private === true }))
    .sort((a, b) => (a.id < b.id ? -1 : 1)),
  trashed,
};
writeFileSync(out, `${JSON.stringify(roster, null, 2)}\n`);
const states = {};
for (const item of roster.items) states[item.state] = (states[item.state] ?? 0) + 1;
console.log(
  JSON.stringify({
    city: id,
    name: c.name ?? "",
    lines,
    unreadable,
    records: facts.byId.size,
    notTaken: merged?.bad?.length ?? 0,
    members: roster.members.length,
    roles: Object.fromEntries(
      ["coordinator", "curator", "inviter"].map((r) => [r, roster.members.filter((m) => m.roles.includes(r)).length]),
    ),
    items: roster.items.length,
    states,
    private: roster.items.filter((i) => i.private).length,
    trashed: trashed.length,
    out,
  }),
);
