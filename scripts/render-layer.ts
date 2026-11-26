// Fills the placeholders of a deployment's layer (deploy/<machine>/layer.json)
// with the operator's values, and prints the layer pol starts with.
//
//   node scripts/render-layer.ts <layer.json> <values.env> [--local] [--create-city] [--site <origin>]
//        [--port <n>] [--data <dir>] [--origin <url>] [--devdir <port>]
//
// A placeholder is a whole JSON string "<NAME>", or <SITE> at the start of a
// string ("<SITE>/login"): the site's origin, from --site or else the values
// file's SITE. The values file has lines
// NAME=value (blank lines and # comments are skipped); it is the operator's,
// kept outside the repository. A value standing for a list item (an entry of
// `appoint`) may hold several, separated by commas, or none (empty). Every placeholder must
// get a value of its shape, or nothing is printed: a layer with "<...>" left
// in it never reaches a machine. --local allows a directory on 127.0.0.1,
// for the rehearsal; without it the directory must be https.
//
// The import of V0.2's data (the `upgrade` row) is optional: when
// V02_IMPORT_KEEP, V02_CITY and V02_ROSTER are all empty or absent, the
// layer's patches for that row are left out and the row stays off, as the
// host bundle ships it. Filled, all three must be, with their shapes.
// Three more are optional within it, each on its own: V02_CITY_KEYS (V0.2's
// cities/<id>.json, the city's provider keys), V02_SOLA_CRED (V0.2's
// sola/<id>.cred.json, the city's Social Layer login) and V02_PREPARED (the
// folder of gardens V0.2's operator prepared, SIBIAN_PREPARED_GARDENS, zumind
// 0169). Empty or absent, the row's `keys`, `sola` or `prepared` is empty and
// that is not carried; filled, an absolute path. Either without the import is refused.
//
// The city's Social Layer row (`sola`, with its automatic intake) is on only
// when SOLA_INTAKE is "on"; empty, absent or "off" leaves its patches out and
// the row off. A copy (--data) is rendered with the intake off: a side port
// or a dry run never takes events in. The `sola` row is not offered to the
// city's switches for the same reason.
//
// A copy (--data) is also rendered with nothing offered to the city's
// switches (the `switch` row, zumind 0182): it runs the rows as the layer
// says, whatever the coordinators chose in the copied records.
//
// Each name is also issued as a handle, <name>.<the site's host>, only when
// HANDLES is "on" (the `garden` row's `domain`); empty, absent or "off" gives
// names only.
//
// The site is kept out of search engines whatever the city's card says only
// when NOINDEX is "on" (the `head` row's `noindex`, zumind 0173): a stand-in
// such as the test environment's. Empty, absent or "off": the card's 公开本城
// decides, as in production.
//
// The other flags make a variant of the same layer for one run, and change
// nothing else:
//   --create-city    the city's keys are made if missing (`cities.create`), once, on the first release
//   --port <n>       the host listens on this port (the side port of the smoke check)
//   --data <dir>     every path under /srv/pol-data is under <dir> instead (a copy, or a temp directory)
//   --origin <url>   one more origin the host answers under (the side port's)
//   --devdir <port>  adds an in-memory did:zu directory on 127.0.0.1:<port>, kept in <data>/directory.jsonl;
//                    rehearsal only (it needs --local)

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseLayer } from "@pol/boot";

const PLACEHOLDER = /^<([A-Z][A-Z0-9_]*)>$/;
/** The site's origin; it may start a string, with a path after it. */
const SITE = "<SITE>";

function readValues(file: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const [i, raw] of readFileSync(file, "utf8").split("\n").entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) throw new Error(`${file}:${i + 1}: not NAME=value`);
    values.set(
      line.slice(0, eq).trim(),
      line
        .slice(eq + 1)
        .trim()
        .replace(/^"(.*)"$/, "$1"),
    );
  }
  return values;
}

/** Whether a value has the shape its placeholder needs; the reason when not. */
function shapeProblem(name: string, value: string, local: boolean): string | undefined {
  if (value === "" || value.includes("<")) return "is empty or still a placeholder";
  switch (name) {
    case "DID_DIRECTORY": {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return "is not a URL";
      }
      if (url.protocol === "https:") return undefined;
      if (local && url.protocol === "http:" && url.hostname === "127.0.0.1") return undefined;
      return "must be an https URL";
    }
    case "FIRST_COORDINATOR_DID":
      return value.split(",").every((did) => /^did:zu:[a-z2-7]{24}$/.test(did.trim())) ? undefined : "must be did:zu DIDs, comma-separated";
    case "SITE":
      return /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]+)?$/.test(value) ? undefined : "must be an origin (scheme, host, port)";
    case "CITY_NAME":
      return value.length <= 64 ? undefined : "is longer than 64 characters";
    case "V02_CITY":
      return /^[0-9a-f]{64}$/.test(value) ? undefined : "must be a V0.2 city id, 64 lowercase hex digits";
    case "V02_IMPORT_KEEP":
    case "V02_ROSTER":
    case "V02_CITY_KEYS":
    case "V02_SOLA_CRED":
    case "V02_PREPARED":
      return /^\/[A-Za-z0-9/._-]+$/.test(value) && !value.endsWith("/") ? undefined : "must be an absolute path";
    default:
      return undefined;
  }
}

function render(value: unknown, values: Map<string, string>, local: boolean, missing: Set<string>): unknown {
  if (typeof value === "string") {
    if (value.startsWith(SITE)) {
      const site = values.get("SITE");
      if (site === undefined) {
        missing.add("SITE");
        return value;
      }
      const problem = shapeProblem("SITE", site, local);
      if (problem !== undefined) throw new Error(`SITE ${problem}`);
      return site + value.slice(SITE.length);
    }
    const name = PLACEHOLDER.exec(value)?.[1];
    if (name === undefined) return value;
    const filled = values.get(name);
    if (OPTIONAL.includes(name) && (filled ?? "") === "") return "";
    if (filled === undefined) {
      missing.add(name);
      return value;
    }
    const problem = shapeProblem(name, filled, local);
    if (problem !== undefined) throw new Error(`${name} ${problem}`);
    return filled;
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const name = typeof item === "string" ? PLACEHOLDER.exec(item)?.[1] : undefined;
      const filled = name === undefined ? undefined : values.get(name);
      // An empty value for a list item is no item: `appoint` may start empty, and be filled once the person has a DID.
      if (filled === "") return [];
      if (filled?.includes(",")) {
        render(item, values, local, missing); // checks the shape
        return filled.split(",").map((part) => part.trim());
      }
      return [render(item, values, local, missing)];
    });
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, values, local, missing)]));
  }
  return value;
}

const DATA = "/srv/pol-data";

/** The values that turn on the import of V0.2's data; all or none. */
const IMPORT = ["V02_IMPORT_KEEP", "V02_CITY", "V02_ROSTER"];

/** The import's optional values, each on its own: empty or absent renders as an empty string. */
const OPTIONAL = ["V02_CITY_KEYS", "V02_SOLA_CRED", "V02_PREPARED"];

/** Leaves out the `upgrade` row's patches when no import value is given; refuses a half-given set. */
function importPatches(layer: { patches: Patch[] }, values: Map<string, string>): { patches: Patch[] } {
  const given = IMPORT.filter((name) => (values.get(name) ?? "") !== "");
  if (given.length === IMPORT.length) return layer;
  if (given.length > 0) throw new Error(`the import of V0.2's data needs all of ${IMPORT.join(", ")}; only ${given.join(", ")} given`);
  const extra = OPTIONAL.filter((name) => (values.get(name) ?? "") !== "");
  if (extra.length > 0) throw new Error(`${extra.join(", ")} needs the import of V0.2's data (${IMPORT.join(", ")})`);
  return { ...layer, patches: layer.patches.filter((p) => p.id !== "upgrade") };
}

/** The value that turns the city's Social Layer row on, with its automatic intake. */
const SOLA = "SOLA_INTAKE";

/** Leaves out the `sola` row's patches unless SOLA_INTAKE is "on"; refuses any other value. */
function solaPatches(layer: { patches: Patch[] }, values: Map<string, string>): { patches: Patch[] } {
  const value = values.get(SOLA) ?? "";
  if (value === "on") return layer;
  if (value !== "" && value !== "off") throw new Error(`${SOLA} is "on", "off" or empty`);
  return { ...layer, patches: layer.patches.filter((p) => p.id !== "sola") };
}

/** The value that issues each name as a handle, <name>.<the site's host> (specs/map.md; owner 2026-11-21, 「做法1」). */
const HANDLES = "HANDLES";

/**
 * With HANDLES "on", the `garden` row issues handles under the site's host (its `domain`); empty, absent or "off"
 * leaves names only. Refuses any other value. The handles answer only once the site's DNS and certificate cover
 * *.<host> and nginx has handles.conf (README.md 「句柄」): deploy.sh installs it with the same value.
 */
function handlePatches(layer: { patches: Patch[] }, values: Map<string, string>): { patches: Patch[] } {
  const value = values.get(HANDLES) ?? "";
  if (value !== "" && value !== "on" && value !== "off") throw new Error(`${HANDLES} is "on", "off" or empty`);
  const site = values.get("SITE") ?? "https://zuchiangmai.com";
  const domain = value === "on" ? new URL(site).hostname : "";
  return {
    ...layer,
    patches: layer.patches.map((p) =>
      p.op === "config" && p.id === "garden"
        ? { ...p, config: { ...(p.config as Record<string, unknown>), domain } }
        : p.op === "insert" && p.row?.id === "garden"
          ? { ...p, row: { ...p.row, config: { ...(p.row.config as Record<string, unknown>), domain } } }
          : p,
    ),
  };
}

/** The value that keeps the site out of search engines whatever the city's card says (zumind 0173). */
const NOINDEX = "NOINDEX";

/**
 * With NOINDEX "on", the `head` row's `noindex` is true; empty, absent or "off" leaves it false, and the card's
 * listing decides. Refuses any other value.
 */
function noindexPatches(layer: { patches: Patch[] }, values: Map<string, string>): { patches: Patch[] } {
  const value = values.get(NOINDEX) ?? "";
  if (value !== "" && value !== "on" && value !== "off") throw new Error(`${NOINDEX} is "on", "off" or empty`);
  return {
    ...layer,
    patches: layer.patches.map((p) =>
      p.op === "config" && p.id === "head" ? { ...p, config: { ...(p.config as Record<string, unknown>), noindex: value === "on" } } : p,
    ),
  };
}

type Patch = { op: string; id?: string; config?: Record<string, unknown>; row?: Record<string, unknown> };

/** The config of a row the layer changes, or an error: a variant only adjusts rows the layer already sets. */
function configOf(patches: Patch[], id: string): Record<string, unknown> {
  const patch = patches.find((p) => p.op === "config" && p.id === id);
  if (!patch?.config) throw new Error(`the layer sets no config for ${id}`);
  return patch.config;
}

function moveData(value: unknown, dir: string): unknown {
  if (typeof value === "string") return value === DATA || value.startsWith(`${DATA}/`) ? dir + value.slice(DATA.length) : value;
  if (Array.isArray(value)) return value.map((v) => moveData(v, dir));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moveData(v, dir)]));
  return value;
}

function main(): void {
  const { positionals, values: flags } = parseArgs({
    allowPositionals: true,
    options: {
      local: { type: "boolean" },
      "create-city": { type: "boolean" },
      site: { type: "string" },
      port: { type: "string" },
      data: { type: "string" },
      origin: { type: "string" },
      devdir: { type: "string" },
    },
  });
  const [layerFile, valuesFile] = positionals;
  if (layerFile === undefined || valuesFile === undefined) {
    console.error(
      "usage: render-layer.ts <layer.json> <values.env> [--local] [--create-city] [--site <origin>] [--port <n>] [--data <dir>] [--origin <url>] [--devdir <port>]",
    );
    process.exit(2);
  }
  const missing = new Set<string>();
  const values = readValues(valuesFile);
  if (flags.site !== undefined) values.set("SITE", flags.site);
  const layer = noindexPatches(
    handlePatches(solaPatches(importPatches(JSON.parse(readFileSync(layerFile, "utf8")) as { patches: Patch[] }, values), values), values),
    values,
  );
  let out = render(layer, values, flags.local === true, missing) as {
    source: string;
    patches: Patch[];
  };
  if (missing.size > 0) throw new Error(`no value for ${[...missing].join(", ")} in ${valuesFile}`);
  if (JSON.stringify(out).match(/"<[A-Z][A-Z0-9_]*>/)) throw new Error("a placeholder is left in the layer");

  const data = flags.data;
  if (data !== undefined) {
    if (!data.startsWith("/") || data.endsWith("/")) throw new Error("--data is an absolute directory, without a trailing slash");
    out = moveData(out, data) as typeof out;
    // A copy never takes events in: the live host does.
    const sola = out.patches.find((p) => p.op === "config" && p.id === "sola");
    if (sola?.config) sola.config.auto = false;
    // A copy follows the layer, not the city's switches (zumind 0182): the copied data holds the coordinators' pol/svc
    // records, and a row they turned on there (social, whose scheduler posts what comes due) would run twice.
    const switches = out.patches.find((p) => p.op === "config" && p.id === "switch");
    if (switches?.config) switches.config.offer = {};
  }
  if (flags["create-city"]) configOf(out.patches, "cities").create = true;
  if (flags.port !== undefined) {
    const port = Number(flags.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("--port is a port number from 1024");
    configOf(out.patches, "http").port = port;
  }
  if (flags.origin !== undefined) {
    const http = configOf(out.patches, "http");
    http.origins = [...((http.origins as string[] | undefined) ?? []), new URL(flags.origin).origin];
  }
  if (flags.devdir !== undefined) {
    if (!flags.local || data === undefined) throw new Error("--devdir is for the rehearsal: it needs --local and --data");
    out.patches.unshift({
      op: "insert",
      row: {
        id: "devdir",
        name: "@pol/devdir/server",
        config: { port: Number(flags.devdir), hostname: "127.0.0.1", file: `${data}/directory.jsonl` },
      },
    });
  }
  parseLayer(out, layerFile);
  console.log(JSON.stringify(out, null, 2));
}

try {
  main();
} catch (err) {
  console.error(`render-layer: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
