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
const builtin = manifests
  .filter((m) => m.default !== false)
  .map((m) => m.id)
  .sort();
const renamed = new Map(manifests.filter((m) => m.was).map((m) => [m.was, m.id]));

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
const trashed = [...events(query, { cities: all, trashed: true }).values()]
  .filter((e) => e.trash && e.polis === id)
  .map((e) => e.id)
  .sort();
const listed = [...events(query, { cities: all }).values()]
  .filter((e) => inCity(e, c) && e.scope === "public" && e.state !== "cancelled")
  .map((e) => e.id)
  .sort();
const cityDefaults = [...new Set(c.defaults.map((app) => renamed.get(app) ?? app))];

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
