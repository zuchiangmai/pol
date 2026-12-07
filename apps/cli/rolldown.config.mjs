const TREE_SHAKEABLE = /[\\/](?:packages[\\/](?:app-kit|contract|zu|boot)|node_modules[\\/](?:@noble|@scure|age-encryption))[\\/]/;
const ENTRY_MAIN = /[\\/]apps[\\/]cli[\\/]src[\\/]main\.ts$/;
const ENTRY_SCHEMA = /[\\/]apps[\\/]cli[\\/]src[\\/]schema\.ts$/;
const LOCAL_READ =
  /[\\/](?:apps[\\/]cli[\\/]src[\\/](?:local-read|args)\.ts|market[\\/]bulletin[\\/]src[\\/]|packages[\\/]device[\\/]src[\\/](?:sqlite-db|sqlite-core|sqlite-views|record-db|sync-set)\.ts)/;
const STRICTLY_COLD =
  /[\\/](?:apps[\\/]cli[\\/]src[\\/](?:agent|mcp|profiles|pass|market-bundle)\.ts|packages[\\/](?:app-(?:identity|notes|passport|hall|workshop|push|services|vault|log)|upgrade|places|garden|names|pod|locale|bundle-(?:host|dev|page|device))|packages[\\/]app-kit[\\/]src[\\/](?:platform\.ts|kinds[\\/](?:spaces|cohorts|materials|forms|site)\.ts)|packages[\\/]device[\\/]src[\\/](?:keys|sync|files|data|link|host-link|confirm|services|env|random|registration|index)\.ts|packages[\\/]zu[\\/]src[\\/](?:vault|login|plc)\.ts|node_modules[\\/](?:@noble[\\/]post-quantum|age-encryption))/;

const NODE_BROWSER_STUBS = {
  "opfs-db.ts": `export const mayKeepOpfs = () => false; export const browserOpfsPage = () => undefined; export class OpfsRecordDb { constructor() { throw new Error("OPFS unavailable in Node CLI"); } }`,
  "opfs-aux.ts": `export const serveAux = () => {}; export class OpfsAuxClient { constructor() { throw new Error("OPFS unavailable in Node CLI"); } } export class MemoryKeyringKv { #m = new Map(); async get(k) { return this.#m.get(k); } async entries() { return [...this.#m.entries()]; } async put(k, v) { this.#m.set(k, v.slice()); } async delete(k) { this.#m.delete(k); } async batch(p, d) { for (const [k, v] of p) this.#m.set(k, v.slice()); for (const k of d) this.#m.delete(k); } close() {} } export class IndexedKeyringKv { constructor() { throw new Error("IndexedDB unavailable in Node CLI"); } } export class OpfsKeyringKv { constructor() { throw new Error("OPFS unavailable in Node CLI"); } } export const openKeyringKv = () => new MemoryKeyringKv();`,
  "idb-migrate.ts": `export const OPFS_RECORDS_ROOT = "pol-records"; export const opfsRecordSubdir = (n) => n; export const purgeOpfsRecordDb = async () => {}; export const removeOpfsRecordDir = async () => {}; export const normalizeLegacyRecord = () => undefined; export const moveIndexedDb = async () => ({ records: 0, sets: 0, waiting: 0, cursors: 0 });`,
  "worker-host.ts": `export const buildOpaqueSandboxHtml = () => ""; export const inspectBundleInWorker = async () => { throw new Error("Browser Worker sandbox unavailable in Node CLI"); }; export class WorkerSandbox { constructor() { throw new Error("Browser Worker sandbox unavailable in Node CLI"); } } export const prepareWorkerPlugin = async () => { throw new Error("Browser Worker sandbox unavailable in Node CLI"); }; export const createWorkerPlugin = () => { throw new Error("Browser Worker sandbox unavailable in Node CLI"); };`,
  "worker-guest.ts": `export const GUEST_RUNTIME = ""; export const buildOpaqueSandboxHtml = () => "";`,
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

export default {
  input: { pol: "apps/cli/src/main.ts" },
  platform: "node",
  external: [/^node:/, "@aztec/sqlite3mc-wasm"],
  plugins: [nodeOnlyBrowserStubs()],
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
          name: "entry",
          test: (id) => ENTRY_MAIN.test(id),
          priority: 50,
          minSize: 0,
        },
        {
          name: "schema",
          test: (id) => ENTRY_SCHEMA.test(id),
          priority: 40,
          minSize: 0,
        },
        {
          name: "cli-local",
          test: (id) => LOCAL_READ.test(id),
          priority: 35,
          minSize: 0,
        },
        {
          name: "cli-core",
          test: (id) => !ENTRY_MAIN.test(id) && !ENTRY_SCHEMA.test(id) && !LOCAL_READ.test(id) && !STRICTLY_COLD.test(id),
          priority: 30,
          minSize: 0,
        },
        {
          name: "cli-extra",
          test: (id) => STRICTLY_COLD.test(id),
          priority: 10,
          minSize: 0,
        },
      ],
    },
  },
};
