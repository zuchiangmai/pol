import { isAbsolute, relative, sep } from "node:path";
import { viteImportGlobPlugin } from "rolldown/experimental";

const TREE_SHAKEABLE = /[\\/](?:packages[\\/](?:app-kit|command|contract|zu|boot)|node_modules[\\/](?:@noble|@scure|age-encryption))[\\/]/;
const ENTRY_MAIN = /[\\/](?:apps[\\/]cli[\\/]src[\\/](?:main|suppress-sqlite-warning)|packages[\\/]command[\\/]src[\\/]suggest)\.ts$/;
const ENTRY_CATALOG = /[\\/](?:packages[\\/]command[\\/]src[\\/]catalog-format|packages[\\/]bundle-cli[\\/]src[\\/]catalog)\.ts$/;
const DAEMON_CLIENT = /[\\/]packages[\\/]command[\\/]src[\\/]daemon-client\.ts$/;
const FAST_DISCOVERY =
  /[\\/](?:packages[\\/]command[\\/]src[\\/](?:disk-discovery|config-store|flags|format|terminal|shaping)\.ts|packages[\\/]contract[\\/]src[\\/]pod\.ts)$/;
const LAZY_PLUGIN = /[\\/](?:market[\\/][^\\/]+[\\/]src[\\/]|packages[\\/](?:app-[^\\/]+|upgrade)[\\/]src[\\/]commands\.ts$)/;
const STRICTLY_COLD =
  /[\\/](?:apps[\\/]cli[\\/]src[\\/](?:mcp|daemon|runtime)\.ts|packages[\\/]command[\\/]src[\\/](?:pass|pass-ops|taint|mcp|daemon|agent|svc|host-ops|plugin-dev|completion|keyring-auth|cli-tools)\.ts|packages[\\/]bundle-(?:cli|device)[\\/]src[\\/]modules\.ts|packages[\\/]bundle-cli[\\/]src[\\/]market-bundle\.ts|packages[\\/]profiles[\\/]|packages[\\/]apps[\\/]src[\\/]roster\.ts|packages[\\/]boot[\\/]src[\\/]sandbox[\\/]worker-(?:host|guest)\.ts|packages[\\/](?:app-(?:identity|notes|passport|hall|workshop|push|services|vault|log)|upgrade|places|garden|names|near|pod|views|locale|bundle-(?:host|dev|page))|packages[\\/]app-kit[\\/]src[\\/](?:platform\.ts|kinds[\\/](?:spaces|cohorts|materials|forms|site)\.ts)|packages[\\/]device[\\/]src[\\/](?:node-storage|keys|sync|files|data|link|host-link|confirm|services|env|random|registration|index)\.ts|packages[\\/]zu[\\/]src[\\/](?:vault|login|plc)\.ts|node_modules[\\/](?:@noble[\\/]post-quantum|age-encryption))/;

const NODE_BROWSER_STUBS = {
  "opfs-db.ts": `export const mayKeepOpfs = () => false; export const browserOpfsPage = () => undefined; export class OpfsRecordDb { constructor() { throw new Error("OPFS unavailable in Node CLI"); } }`,
  "opfs-aux.ts": `export const serveAux = () => {}; export class OpfsAuxClient { constructor() { throw new Error("OPFS unavailable in Node CLI"); } } export class MemoryKeyringKv { #m = new Map(); async get(k) { return this.#m.get(k); } async entries() { return [...this.#m.entries()]; } async put(k, v) { this.#m.set(k, v.slice()); } async delete(k) { this.#m.delete(k); } async batch(p, d) { for (const [k, v] of p) this.#m.set(k, v.slice()); for (const k of d) this.#m.delete(k); } close() {} } export class IndexedKeyringKv { constructor() { throw new Error("IndexedDB unavailable in Node CLI"); } } export class OpfsKeyringKv { constructor() { throw new Error("OPFS unavailable in Node CLI"); } } export const openKeyringKv = () => new MemoryKeyringKv();`,
  "idb-migrate.ts": `export const OPFS_RECORDS_ROOT = "pol-records"; export const opfsRecordSubdir = (n) => n; export const purgeOpfsRecordDb = async () => {}; export const removeOpfsRecordDir = async () => {}; export const normalizeLegacyRecord = () => undefined; export const moveIndexedDb = async () => ({ records: 0, sets: 0, waiting: 0, cursors: 0 });`,
};

function nodeOnlyBrowserStubs() {
  return {
    name: "pol-cli-node-stubs",
    load(id) {
      for (const [suffix, code] of Object.entries(NODE_BROWSER_STUBS)) {
        if (
          id.endsWith(`/packages/device/src/${suffix}`) ||
          id.endsWith(`\\packages\\device\\src\\${suffix}`) ||
          id.endsWith(`/packages/boot/src/sandbox/${suffix}`) ||
          id.endsWith(`\\packages\\boot\\src\\sandbox\\${suffix}`)
        ) {
          return code;
        }
      }
      return null;
    },
  };
}

function workspaceInputs() {
  return {
    name: "pol-cli-workspace-inputs",
    generateBundle() {
      const files = new Set(["apps/cli/rolldown.config.mjs", "package-lock.json"]);
      for (const id of this.getModuleIds()) {
        if (!isAbsolute(id)) continue;
        const path = relative(process.cwd(), id).split(sep).join("/");
        const workspace = /^((?:apps|market|packages|vendor)\/(?:client\/)?[^/]+)\//.exec(path)?.[1];
        if (!workspace || path.includes("/node_modules/")) continue;
        files.add(path);
        files.add(`${workspace}/package.json`);
      }
      this.emitFile({ type: "asset", fileName: "inputs.json", source: JSON.stringify([...files].sort()) });
    },
  };
}

export default {
  input: { pol: "apps/cli/src/main.ts" },
  platform: "node",
  external: [/^node:/, "@aztec/sqlite3mc-wasm"],
  transform: { define: { POL_PACKED_CLI: "true" } },
  plugins: [viteImportGlobPlugin({ root: process.cwd() }), nodeOnlyBrowserStubs(), workspaceInputs()],
  treeshake: {
    moduleSideEffects: (id) => !TREE_SHAKEABLE.test(id),
    propertyReadSideEffects: false,
    unknownGlobalSideEffects: false,
    manualPureFunctions: [
      "record",
      "local",
      "declareTypes",
      "defineCommands",
      "fields",
      "domain",
      "cell",
      "Object.freeze",
      "s.object",
      "s.string",
      "s.text",
      "s.int",
      "s.boolean",
      "s.optional",
      "s.array",
      "s.oneOf",
      "s.doc",
      "s.bytes",
      "s.map",
      "s.cid",
      "s.ref",
      "field.string",
      "field.integer",
      "field.boolean",
      "field.volatile",
      "field.strings",
    ],
  },
  output: {
    dir: "apps/cli/dist",
    entryFileNames: "[name].mjs",
    chunkFileNames: "chunks/[name]-[hash].mjs",
    format: "esm",
    minify: true,
    banner: "#!/usr/bin/env node",
    codeSplitting: {
      groups: [
        {
          debugName: "workshop",
          name: (id) => {
            const entry = /[\\/]packages[\\/]bundle-device[\\/]src[\\/]workshop[\\/]([^\\/]+)[\\/]([^\\/]+)[\\/]/.exec(id);
            return entry ? `workshop-${entry[1]}-${entry[2]}` : null;
          },
          priority: 45,
          minSize: 0,
          includeDependenciesRecursively: false,
        },
        {
          name: "entry",
          test: (id) => ENTRY_MAIN.test(id),
          priority: 50,
          minSize: 0,
        },
        {
          name: "catalog",
          test: (id) => ENTRY_CATALOG.test(id),
          priority: 40,
          minSize: 0,
        },
        {
          name: "fast-discovery",
          test: (id) => FAST_DISCOVERY.test(id),
          priority: 36,
          minSize: 0,
        },
        {
          name: "daemon-client",
          test: (id) => DAEMON_CLIENT.test(id),
          priority: 35,
          minSize: 0,
        },
        {
          name: "cli-core",
          test: (id) =>
            !ENTRY_MAIN.test(id) &&
            !ENTRY_CATALOG.test(id) &&
            !FAST_DISCOVERY.test(id) &&
            !DAEMON_CLIENT.test(id) &&
            !LAZY_PLUGIN.test(id) &&
            !STRICTLY_COLD.test(id),
          priority: 30,
          minSize: 0,
        },
        {
          name: "cli-extra",
          test: (id) => !LAZY_PLUGIN.test(id) && STRICTLY_COLD.test(id),
          priority: 10,
          minSize: 0,
        },
      ],
    },
  },
};
