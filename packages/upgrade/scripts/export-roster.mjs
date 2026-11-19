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
//   listed          src/lib/ev.js events() and inCity(): the events V0.2's
//                   calendar (src/apps/events home.tsx, `ofCity` for a
//                   visitor) shows in this city now: inCity, public, not
//                   cancelled; trashed and removed ones are not in events()
//   defaults        the apps V0.2 installs without a record: `builtin`, its
//                   built-in apps whose manifest does not say default: false
//                   (src/apps/catalog.js DEFAULTS, over the same manifests),
//                   and `city`, the city's own default installs (polis.js
//                   c.defaults: polis/default by a coordinator, and the
//                   featured app), an old id read as the app's id now
//                   (a manifest's `was`, as src/system/apps-core.js reads it)
//   sola            the city's Social Layer records V0.2 counts now, by id:
//                   the newest sola/bind by someone who could manage then
//                   (src/lib/sola.js bindOf), the newest sola/rule and, for
//                   each group, sola/follow by someone who could review then
//                   (ruleOf, followsOf), the newest polis/sola of each group
//                   (src/lib/solaauto.js grants), each event's newest
//                   sola/pick by its host and by a reviewer (picksOf), every
//                   sola/skip by a reviewer (skipsOf), and the newest
//                   polis/account of each account (src/lib/solahosts.ts
//                   accountsOf, its shapes and reviewAt)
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
const { cities, stewardsOf, stewardAt, reviewAt } = await import(join(src, "lib", "polis.js"));
const { archive } = await import(join(src, "lib", "arc.js"));
const { events, inCity, isHost } = await import(join(src, "lib", "ev.js"));
const { grants } = await import(join(src, "lib", "solaauto.js"));

// V0.2's built-in apps and services, from their manifests: the same files src/apps/catalog.js collects.
const manifests = [];
for (const dir of ["apps", "services"]) {
  for (const name of readdirSync(join(src, dir)).sort()) {
    const file = join(src, dir, name, "manifest.js");
    try {
      if (!statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    manifests.push((await import(file)).default);
  }
}
// src/apps/catalog.js: DEFAULTS are the built-in ids whose manifest does not say default: false.
const builtin = manifests
  .filter((m) => m.default !== false)
  .map((m) => m.id)
  .sort();
// src/system/apps-core.js idOf: an id an app had before (`was`) counts as its id now.
const renamed = new Map(manifests.filter((m) => m.was).map((m) => [m.was, m.id]));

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
// What V0.2's calendar shows in this city now (src/apps/events: home.tsx lists `ofCity(e, c)` and not cancelled;
// index.js ofCity is inCity and, for someone who does not live there, scope public). events() leaves out the
// trashed and removed ones itself.
const listed = [...events(query, { cities: all }).values()]
  .filter((e) => inCity(e, c) && e.scope === "public" && e.state !== "cancelled")
  .map((e) => e.id)
  .sort();
const cityDefaults = [...new Set(c.defaults.map((app) => renamed.get(app) ?? app))];

// The Social Layer records V0.2 counts now (src/lib/sola.js and solaauto.js, with src/system/city-core.js canIn's
// "manage" and "review" at the moment of signing): for each key, the newest as sola.js `latest` orders them.
const SOLA_ID = /^[\w.:-]{1,80}$/;
const newestOf = (list, ok, keyOf) => {
  const best = new Map();
  for (const r of list) {
    const k = keyOf(r);
    if (k === undefined || !ok(r.by, r.at)) continue;
    const was = best.get(k);
    if (!was || r.at > was.at || (r.at === was.at && r.id > was.id)) best.set(k, r);
  }
  return [...best.values()].map((r) => r.id);
};
const manageAt = (by, at) => stewardAt(c, by, at);
const reviewNow = (by, at) => reviewAt(c, by, at);
const toCity = (r) => r.links?.[0] === id;
const groupOf = (r) => (toCity(r) && typeof r.body?.group?.id === "string" ? r.body.group.id : undefined);
const counted = [
  ...newestOf(query("sola/bind"), manageAt, (r) => (toCity(r) ? "bind" : undefined)),
  ...newestOf(query("sola/rule"), reviewNow, (r) => (toCity(r) ? "rule" : undefined)),
  ...newestOf(query("sola/follow"), reviewNow, groupOf),
  ...[...grants(c).values()].map((list) => list.at(-1).id),
  ...query("sola/skip")
    .filter((r) => toCity(r) && reviewNow(r.by, r.at) && Array.isArray(r.body?.ids))
    .map((r) => r.id),
  ...newestOf(query("polis/account"), reviewNow, (r) => {
    const b = r.body || {};
    const off = b.on === false;
    if (!toCity(r) || typeof b.from !== "string" || !b.from || b.from.length > 40 || typeof b.id !== "string" || !SOLA_ID.test(b.id))
      return undefined;
    if (off ? r.links.length !== 1 : r.links.length !== 2 || !/^[0-9a-f]{64}$/.test(r.links[1])) return undefined;
    return `${b.from} ${b.id}`;
  }),
];
// Picks: for each of the city's events, the last by one who hosted it then and the last by one who could review then.
const allEvents = events(query, { cities: all, trashed: true, removed: true });
const picks = new Map();
for (const r of query("sola/pick")
  .filter((x) => typeof x.body?.on === "boolean")
  .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))) {
  const e = allEvents.get(r.links?.[0]);
  if (!e || e.polis !== id) continue;
  const side = picks.get(e.id) ?? {};
  if (isHost(e, r.by, r.at)) side.host = r.id;
  if (reviewNow(r.by, r.at)) side.city = r.id;
  picks.set(e.id, side);
}
for (const side of picks.values()) counted.push(...new Set([side.host, side.city].filter(Boolean)));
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
  listed,
  defaults: { builtin, city: cityDefaults },
  sola: [...new Set(counted)].sort(),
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
    listed: listed.length,
    defaults: roster.defaults,
    sola: roster.sola.length,
    out,
  }),
);
