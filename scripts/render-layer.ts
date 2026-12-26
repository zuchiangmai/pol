import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseLayer } from "@pol/boot";

const PLACEHOLDER = /^<([A-Z][A-Z0-9_]*)>$/;
const SITE = "<SITE>";
const SITE_HOST = "<SITE_HOST>";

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
    if (value === SITE_HOST) {
      const site = values.get("SITE");
      if (site === undefined) {
        missing.add("SITE");
        return value;
      }
      const problem = shapeProblem("SITE", site, local);
      if (problem !== undefined) throw new Error(`SITE ${problem}`);
      return new URL(site).hostname.toLowerCase();
    }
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
      if (filled === "") return [];
      if (filled?.includes(",")) {
        render(item, values, local, missing);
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

const IMPORT = ["V02_IMPORT_KEEP", "V02_CITY", "V02_ROSTER"];

const OPTIONAL = ["V02_CITY_KEYS", "V02_SOLA_CRED", "V02_PREPARED"];

function importPatches(layer: { patches: Patch[] }, values: Map<string, string>): { patches: Patch[] } {
  const given = IMPORT.filter((name) => (values.get(name) ?? "") !== "");
  if (given.length === IMPORT.length) return layer;
  if (given.length > 0) throw new Error(`the import of V0.2's data needs all of ${IMPORT.join(", ")}; only ${given.join(", ")} given`);
  const extra = OPTIONAL.filter((name) => (values.get(name) ?? "") !== "");
  if (extra.length > 0) throw new Error(`${extra.join(", ")} needs the import of V0.2's data (${IMPORT.join(", ")})`);
  return { ...layer, patches: layer.patches.filter((p) => p.id !== "upgrade") };
}

const SOLA = "SOLA_INTAKE";

function solaPatches(layer: { patches: Patch[] }, values: Map<string, string>): { patches: Patch[] } {
  const value = values.get(SOLA) ?? "";
  if (value === "on") return layer;
  if (value !== "" && value !== "off") throw new Error(`${SOLA} is "on", "off" or empty`);
  return { ...layer, patches: layer.patches.filter((p) => p.id !== "sola") };
}

const HANDLES = "HANDLES";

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

const NOINDEX = "NOINDEX";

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
    out.patches = out.patches.map((p) =>
      p.op === "disabled" && (p.id === "demos" || p.id === "agent" || p.id === "workflow" || p.id === "venue")
        ? { ...p, disabled: true }
        : p,
    );
    const sola = out.patches.find((p) => p.op === "config" && p.id === "sola");
    if (sola?.config) sola.config.auto = false;
    const echo = out.patches.find((p) => p.op === "config" && p.id === "echo");
    if (echo?.config) echo.config.autoSyncMs = 0;
    else if (out.patches.some((p) => p.id === "echo")) out.patches.push({ op: "config", id: "echo", config: { autoSyncMs: 0 } });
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
