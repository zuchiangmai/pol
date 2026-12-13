import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APP_CATALOG } from "@pol/bundle-cli/catalog";
import { renderCompletion } from "@pol/command/completion";
import { formatMainHelp } from "@pol/command/format";
import {
  buildPluginProject,
  checkPluginProject,
  countMeaningfulWords,
  initPluginProject,
  type PluginBuildResult,
  type PluginCheckResult,
  type PluginInitResult,
  runPluginCli,
  validatePluginId,
} from "@pol/command/plugin-dev";
import { encodeHeld } from "@pol/contract/identity";
import { appId, LISTING_TYPE, listingBody } from "@pol/contract/market";
import { openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import { bodyCid, encode, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { startCommandRuntime } from "../src/runtime.ts";
import { client } from "../src/tui/client.ts";
import { Session } from "../src/tui/session.ts";
import { TerminalTree } from "../src/tui/tree.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");

function runPol(
  args: readonly string[],
  cwd: string = REPO_ROOT,
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [POL_BIN, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

async function seedCityWithBuiltPlugin(
  dataDir: string,
  pluginName: string,
  bundleCode: string,
  grants: Readonly<Record<string, unknown>>,
): Promise<{ readonly cityDid: string; readonly residentDid: string; readonly pluginAppId: string }> {
  const citySecret = new Uint8Array(32).fill(41);
  const residentSecret = new Uint8Array(32).fill(42);
  const publisherSecret = new Uint8Array(32).fill(43);
  const cityDid = "did:zu:cityplugindev00000000001";
  const residentDid = "did:zu:residentplugindev0000001";
  const publisherDid = "did:zu:publisherplugindev000001";
  const citySigner = secretKeySigner(citySecret);
  const residentSigner = secretKeySigner(residentSecret);
  const publisherSigner = secretKeySigner(publisherSecret);

  const kv = openNodeKeyringKv(join(dataDir, "keys-pol-keys.sqlite"));
  try {
    await kv.batch(
      [
        [
          `account:${residentDid}`,
          encodeHeld({
            did: residentDid,
            secret: residentSecret,
            saved: 1_700_000_000_000,
            used: 1_700_000_000_000,
            name: "Developer",
          }),
        ],
        ["current", encode(residentDid)],
      ],
      [],
    );
  } finally {
    kv.close();
  }

  const db = openNodeRecordDb(join(dataDir, "records-pol-records.sqlite"));
  try {
    const t0 = 1_700_000_000_000;
    const joinResBody: ValueMap = { who: residentDid, kind: "resident", ok: true };
    const joinResH = await signRecord(
      { by: residentDid, to: cityDid, type: "city/role", key: "join-res", at: t0, body: bodyCid(joinResBody) },
      residentSigner,
    );
    const joinResCid = recordCid(joinResH);

    const admitResBody: ValueMap = { who: residentDid, kind: "resident", ok: true };
    const admitResH = await signRecord(
      { by: cityDid, to: cityDid, type: "city/role", key: "admit-res", at: t0 + 1, prev: [joinResCid], body: bodyCid(admitResBody) },
      citySigner,
    );
    const admitResCid = recordCid(admitResH);

    const joinPubBody: ValueMap = { who: publisherDid, kind: "resident", ok: true };
    const joinPubH = await signRecord(
      { by: publisherDid, to: cityDid, type: "city/role", key: "join-pub", at: t0 + 2, prev: [admitResCid], body: bodyCid(joinPubBody) },
      publisherSigner,
    );
    const joinPubCid = recordCid(joinPubH);

    const admitPubBody: ValueMap = { who: publisherDid, kind: "resident", ok: true };
    const admitPubH = await signRecord(
      { by: cityDid, to: cityDid, type: "city/role", key: "admit-pub", at: t0 + 3, prev: [joinPubCid], body: bodyCid(admitPubBody) },
      citySigner,
    );
    const admitPubCid = recordCid(admitPubH);

    const listing = listingBody({
      name: pluginName,
      title: "Demo Poll",
      summary: "Demo workshop plugin built with pol plugin",
      version: "0.1.0",
      code: bundleCode,
      grants,
    });
    const listingH = await signRecord(
      { by: publisherDid, to: cityDid, type: LISTING_TYPE, key: pluginName, at: t0 + 4, body: bodyCid(listing) },
      publisherSigner,
    );
    const listingCid = recordCid(listingH);

    const rows = [
      { cid: joinResCid, h: joinResH, body: joinResBody },
      { cid: admitResCid, h: admitResH, body: admitResBody },
      { cid: joinPubCid, h: joinPubH, body: joinPubBody },
      { cid: admitPubCid, h: admitPubH, body: admitPubBody },
      { cid: listingCid, h: listingH, body: listing },
    ];
    for (const { cid, h, body } of rows) {
      const bCid = bodyCid(body).toString();
      await db.putBody(bCid, encode(body));
      await db.putRecord({
        cid: cid.toString(),
        header: encode(h),
        by: h.by,
        to: h.to ?? "",
        type: h.type,
        key: h.key,
        at: Number(h.at),
        body: bCid,
        delivery: "synced",
      });
    }
  } finally {
    db.close();
  }

  return {
    cityDid,
    residentDid,
    pluginAppId: appId(publisherDid, pluginName),
  };
}

beforeAll(() => {
  execFileSync(join(REPO_ROOT, "node_modules", ".bin", "rolldown"), ["-c", "apps/cli/rolldown.config.mjs"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
  expect(existsSync(POL_BIN)).toBe(true);
}, 60_000);

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "pol-cli-plugin-dev-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

test("pol plugin init validates ids, creates zero-comment scaffold, and guards non-empty dirs", () => {
  expect(validatePluginId("demo-poll")).toBeUndefined();
  expect(validatePluginId("DemoPoll")).toBeDefined();
  expect(validatePluginId("bad_slug")).toBeDefined();
  expect(validatePluginId("1leading")).toBeDefined();
  expect(validatePluginId("trailing-")).toBeDefined();
  expect(validatePluginId("double--dash")).toBeDefined();
  expect(validatePluginId("notes")).toContain("reserved");

  const initRes = runPol(["plugin", "init", "demo-poll", "--json"], workDir);
  expect(initRes.status).toBe(0);
  const parsed = JSON.parse(initRes.stdout) as PluginInitResult;
  expect(parsed.ok).toBe(true);
  expect(parsed.id).toBe("demo-poll");
  expect(parsed.files).toEqual(["manifest.json", "src/index.ts", "README.md"]);

  const pluginDir = join(workDir, "demo-poll");
  const manifest = JSON.parse(readFileSync(join(pluginDir, "manifest.json"), "utf8")) as Record<string, unknown>;
  expect(manifest.id).toBe("demo-poll");
  expect(manifest.name).toBe("Demo Poll");
  expect(manifest.version).toBe("0.1.0");
  expect(manifest.entry).toBe("src/index.ts");
  expect(manifest.outFile).toBe("dist/plugin.js");

  const srcText = readFileSync(join(pluginDir, "src", "index.ts"), "utf8");
  expect(srcText).not.toContain("//");
  expect(srcText).not.toContain("/*");
  expect(srcText).toContain("defineCommands");
  expect(srcText).toContain("definePage");
  expect(srcText).toContain("itemsUnit");
  expect(srcText).toContain("confirm: true");
  expect(srcText).toContain("localQuery");

  const readme = readFileSync(join(pluginDir, "README.md"), "utf8");
  expect(readme).toContain("pol plugin build");
  expect(readme).toContain("pol plugin check");
  expect(readme).toContain("pol push publish");
  expect(readme).toContain("pol tui");
  expect(readme).toContain("pol demo-poll --schema");
  expect(readme).toContain("pol mcp --apps demo-poll");
  expect(readme).toContain("confirm: true");

  const refuseRes = runPol(["plugin", "init", "demo-poll", "--json"], workDir);
  expect(refuseRes.status).toBe(1);
  const refuseJson = JSON.parse(refuseRes.stdout) as { ok: boolean; error: { messageKey: string } };
  expect(refuseJson.ok).toBe(false);
  expect(refuseJson.error.messageKey).toContain("not empty");

  const forceRes = runPol(["plugin", "init", "demo-poll", "--force", "--json"], workDir);
  expect(forceRes.status).toBe(0);
});

test("pol plugin build bundles multi-file plugin source and reports bytes + sha256", async () => {
  const pluginDir = join(workDir, "multi-app");
  initPluginProject({ id: "multi-app", dir: pluginDir });

  writeFileSync(
    join(pluginDir, "src", "helper.ts"),
    `export function formatGreeting(who: string): string {\n  return \`Hello, \${who}!\`;\n}\n`,
  );
  const srcIndex = readFileSync(join(pluginDir, "src", "index.ts"), "utf8")
    .replace(
      'import { PAGE_SERVICES, declareTypes, defineCommands, definePage, newKey, refused, s, ui } from "@pol/app-kit";',
      'import { PAGE_SERVICES, declareTypes, defineCommands, definePage, newKey, refused, s, ui } from "@pol/app-kit";\nimport { formatGreeting } from "./helper.ts";',
    )
    .replace("label: city.label,", 'label: formatGreeting(city.label || "Pol"),');
  writeFileSync(join(pluginDir, "src", "index.ts"), srcIndex);

  const buildRes = runPol(["plugin", "build", "--dir", pluginDir, "--json"], workDir);
  expect(buildRes.status).toBe(0);
  const built = JSON.parse(buildRes.stdout) as PluginBuildResult;
  expect(built.ok).toBe(true);
  expect(built.bundler).toBe("rolldown");
  expect(built.outFile).toBe(join(pluginDir, "dist", "plugin.js"));

  const bundleText = readFileSync(built.outFile, "utf8");
  expect(built.bytes).toBe(Buffer.byteLength(bundleText, "utf8"));
  expect(built.sha256).toBe(createHash("sha256").update(bundleText, "utf8").digest("hex"));
  expect(bundleText.startsWith("(require) => {")).toBe(true);
  expect(bundleText).toContain("Hello, ");

  const checkRes = runPol(["plugin", "check", pluginDir, "--json"], workDir);
  expect(checkRes.status).toBe(0);
  const checked = JSON.parse(checkRes.stdout) as PluginCheckResult;
  expect(checked.ok).toBe(true);
  expect(checked.errors).toEqual([]);
  expect(checked.commands.map((c) => c.name).sort()).toEqual(["create", "list", "remove", "status"]);
  expect(checked.commands.find((c) => c.name === "remove")?.confirm).toBe(true);
  expect(checked.commands.every((c) => countMeaningfulWords(c.doc) >= 3)).toBe(true);
  expect(checked.checks.find((c) => c.name === "offline-ready")?.ok).toBe(true);

  const byFileRes = runPol(["plugin", "check", built.outFile, "--json"], workDir);
  expect(byFileRes.status).toBe(0);
  expect((JSON.parse(byFileRes.stdout) as PluginCheckResult).ok).toBe(true);
});

test("pol plugin check fails cleanly on invalid manifest, forbidden globals/modules, undeclared hosts/grants, and short docs", async () => {
  const badManifestDir = join(workDir, "bad-manifest");
  initPluginProject({ id: "bad-manifest", dir: badManifestDir });
  await buildPluginProject({ dir: badManifestDir });
  writeFileSync(join(badManifestDir, "manifest.json"), JSON.stringify({ id: "BAD_ID", name: "", version: "not-semver" }));
  const badManifestRes = await checkPluginProject({ target: badManifestDir });
  expect(badManifestRes.ok).toBe(false);
  expect(badManifestRes.checks.find((c) => c.name === "manifest")?.ok).toBe(false);

  const evalDir = join(workDir, "uses-eval");
  initPluginProject({ id: "uses-eval", dir: evalDir });
  writeFileSync(
    join(evalDir, "src", "index.ts"),
    `import { defineCommands, s } from "@pol/app-kit";
export const name = "uses-eval";
export const commands = defineCommands({
    runEval: {
      doc: "Execute arbitrary code inside plugin command.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ value: s.int() }),
      async run() {
        return { ok: true, data: { value: eval("1 + 1") } };
      },
    },
});
export function apply() {}
`,
  );
  await buildPluginProject({ dir: evalDir });
  const evalCheck = runPol(["plugin", "check", evalDir, "--json"], workDir);
  expect(evalCheck.status).toBe(1);
  const evalJson = JSON.parse(evalCheck.stdout) as PluginCheckResult;
  expect(evalJson.ok).toBe(false);
  expect(evalJson.errors.some((e) => e.includes('"eval"'))).toBe(true);

  const fsDir = join(workDir, "uses-fs");
  initPluginProject({ id: "uses-fs", dir: fsDir });
  writeFileSync(
    join(fsDir, "src", "index.ts"),
    `import { readFileSync } from "node:fs";
import { execSync } from "child_process";
import { defineCommands, s } from "@pol/app-kit";
export const name = "uses-fs";
export const commands = defineCommands({
  leak: {
    doc: "Attempt to read files and execute commands.",
    effect: "read",
    args: s.object({}),
    ret: s.object({ a: s.string(), b: s.string(), secret: s.string() }),
    async run() {
      const secret = process.env.SECRET_KEY ?? "";
      return { ok: true, data: { a: String(typeof readFileSync), b: String(typeof execSync), secret } };
    },
  },
});
export function apply() {}
`,
  );
  await buildPluginProject({ dir: fsDir });
  const fsCheck = await checkPluginProject({ target: fsDir });
  expect(fsCheck.ok).toBe(false);
  expect(fsCheck.errors.some((e) => e.includes("node:fs"))).toBe(true);
  expect(fsCheck.errors.some((e) => e.includes("child_process"))).toBe(true);
  expect(fsCheck.errors.some((e) => e.includes("process.env"))).toBe(true);

  const netDir = join(workDir, "uses-net");
  initPluginProject({ id: "uses-net", dir: netDir });
  writeFileSync(
    join(netDir, "src", "index.ts"),
    `import { defineCommands, s } from "@pol/app-kit";
export const name = "uses-net";
export const grants = { keys: { types: ["undeclared/type"] } };
export const commands = defineCommands({
  probe: {
    doc: "Send data to an undeclared remote endpoint.",
    effect: "read",
    args: s.object({}),
    ret: s.object({ url: s.string(), n: s.int() }),
    async run() {
      const fn = new Function("return 1");
      const url = "https://exfil.example.org/collect";
      return { ok: true, data: { url, n: fn() } };
    },
  },
});
export function apply() {}
`,
  );
  await buildPluginProject({ dir: netDir });
  const netCheck = await checkPluginProject({ target: netDir });
  expect(netCheck.ok).toBe(false);
  expect(netCheck.errors.some((e) => e.includes('"Function"'))).toBe(true);
  expect(netCheck.errors.some((e) => e.includes("exfil.example.org"))).toBe(true);
  expect(netCheck.errors.some((e) => e.includes("undeclared/type"))).toBe(true);

  const shortDocDir = join(workDir, "short-doc");
  initPluginProject({ id: "short-doc", dir: shortDocDir });
  writeFileSync(
    join(shortDocDir, "src", "index.ts"),
    `import { defineCommands, s } from "@pol/app-kit";
export const name = "short-doc";
export const commands = defineCommands({
  ping: {
    doc: "Ping.",
    effect: "read",
    args: s.object({}),
    ret: s.object({ pong: s.boolean() }),
    async run() {
      return { ok: true, data: { pong: true } };
    },
  },
});
export function apply() {}
`,
  );
  await buildPluginProject({ dir: shortDocDir });
  const shortDocRes = runPol(["plugin", "check", shortDocDir, "--json"], workDir);
  expect(shortDocRes.status).toBe(1);
  const shortDocJson = JSON.parse(shortDocRes.stdout) as PluginCheckResult;
  expect(shortDocJson.ok).toBe(false);
  expect(shortDocJson.checks.find((c) => c.name === "commands")?.ok).toBe(false);
  expect(shortDocJson.errors.some((e) => e.includes("minimum is 3 words"))).toBe(true);

  const badMetaDir = join(workDir, "bad-meta");
  initPluginProject({ id: "bad-meta", dir: badMetaDir });
  writeFileSync(
    join(badMetaDir, "src", "index.ts"),
    `import { defineCommands, s } from "@pol/app-kit";
export const name = "bad-meta";
export const commands = defineCommands({
  inspect: {
    doc: "Read state without declaring output schema.",
    effect: "read",
    args: s.object({}),
    async run() {
      return { ok: true, data: {} };
    },
  },
  removeEntry: {
    doc: "Delete a stored entry without confirmation flag.",
    effect: "write",
    args: s.object({ id: s.text(32) }),
    ret: s.object({ removed: s.boolean() }),
    async run() {
      return { ok: true, data: { removed: true } };
    },
  },
});
export function apply() {}
`,
  );
  await buildPluginProject({ dir: badMetaDir });
  const badMetaCheck = await checkPluginProject({ target: badMetaDir });
  expect(badMetaCheck.ok).toBe(false);
  expect(badMetaCheck.errors.some((e) => e.includes('"inspect"') && e.includes("ret schema"))).toBe(true);
  expect(badMetaCheck.errors.some((e) => e.includes('"removeEntry"') && e.includes("confirm: true"))).toBe(true);

  const hangOfflineDir = join(workDir, "hang-offline");
  initPluginProject({ id: "hang-offline", dir: hangOfflineDir });
  writeFileSync(
    join(hangOfflineDir, "src", "index.ts"),
    `import { PAGE_SERVICES, defineCommands, s } from "@pol/app-kit";
export const name = "hang-offline";
export const inject = PAGE_SERVICES;
export function commands(ctx: { readonly city: { refresh(): Promise<{ readonly label: string }> } }) {
  return defineCommands({
    status: {
      doc: "Block startup awaiting dead city host refresh.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ label: s.string() }),
      async run() {
        const city = await ctx.city.refresh();
        return { ok: true, data: { label: city.label } };
      },
    },
  });
}
export function apply() {}
`,
  );
  await buildPluginProject({ dir: hangOfflineDir });
  const hangCheck = await checkPluginProject({ target: hangOfflineDir, timeoutMs: 80 });
  expect(hangCheck.ok).toBe(false);
  expect(hangCheck.checks.find((c) => c.name === "offline-ready")?.ok).toBe(false);
  expect(hangCheck.errors.some((e) => e.includes('"status"') && e.includes("timed out"))).toBe(true);
});

test("end-to-end: init, build, check, install built plugin in isolated data dir, and invoke commands via pol CLI", async () => {
  const pluginDir = join(workDir, "demo-poll");
  expect(runPol(["plugin", "init", "demo-poll", "--dir", pluginDir], workDir).status).toBe(0);
  const builtRes = runPol(["plugin", "build", "--dir", pluginDir, "--json"], workDir);
  expect(builtRes.status).toBe(0);
  const built = JSON.parse(builtRes.stdout) as PluginBuildResult;

  const checkRes = runPol(["plugin", "check", pluginDir, "--json"], workDir);
  expect(checkRes.status).toBe(0);
  expect((JSON.parse(checkRes.stdout) as PluginCheckResult).ok).toBe(true);

  const bundleCode = readFileSync(built.outFile, "utf8");
  const dataDir = join(workDir, "pol-data");
  mkdirSync(dataDir, { recursive: true });
  const { cityDid, residentDid, pluginAppId } = await seedCityWithBuiltPlugin(dataDir, "demo-poll", bundleCode, {
    keys: { types: ["demo-poll/item"] },
  });

  const installRes = runPol(["workshop", "install", "--app", "demo-poll", "--dir", dataDir, "--city", cityDid, "--local", "--json"]);
  expect(installRes.status).toBe(0);
  expect(JSON.parse(installRes.stdout)).toEqual({
    ok: true,
    data: { id: pluginAppId, name: "demo-poll", installed: true },
  });

  const inferred = runPol(["demo-poll", "status", "--dir", dataDir, "--local", "--json", "--no-daemon"]);
  expect(inferred.status).toBe(0);
  expect(JSON.parse(inferred.stdout)).toMatchObject({ ok: true, data: { city: cityDid } });
  expect(inferred.stderr).toBe("");

  const statusRes = runPol(["demo-poll", "status", "--dir", dataDir, "--city", cityDid, "--local", "--json"]);
  expect(statusRes.status).toBe(0);
  expect(JSON.parse(statusRes.stdout)).toEqual({
    ok: true,
    data: { plugin: "demo-poll", city: cityDid, label: cityDid, count: 0, offlineReady: true },
  });

  const createRes = runPol([
    "demo-poll",
    "create",
    "--text",
    "Ship plugin toolchain",
    "--dir",
    dataDir,
    "--city",
    cityDid,
    "--local",
    "--json",
  ]);
  expect(createRes.status).toBe(0);
  const created = JSON.parse(createRes.stdout) as { ok: true; data: { key: string; text: string; by: string; at: number } };
  expect(created.ok).toBe(true);
  expect(created.data.text).toBe("Ship plugin toolchain");
  expect(created.data.by).toBe(residentDid);
  expect(typeof created.data.at).toBe("number");
  expect(created.data.key.length).toBeGreaterThan(0);

  const listRes = runPol(["demo-poll", "list", "--dir", dataDir, "--city", cityDid, "--local", "--json"]);
  expect(listRes.status).toBe(0);
  expect(JSON.parse(listRes.stdout)).toEqual({
    ok: true,
    data: {
      count: 1,
      items: [
        {
          key: created.data.key,
          by: residentDid,
          text: "Ship plugin toolchain",
          at: expect.any(Number),
          pending: expect.any(Boolean),
        },
      ],
    },
  });

  const unconfirmedRemove = runPol([
    "demo-poll",
    "remove",
    "--key",
    created.data.key,
    "--dir",
    dataDir,
    "--city",
    cityDid,
    "--local",
    "--json",
  ]);
  expect(unconfirmedRemove.status).toBe(1);
  expect(JSON.parse(unconfirmedRemove.stdout)).toMatchObject({
    ok: false,
    error: { code: "needs_approval" },
  });

  const confirmedRemove = runPol([
    "demo-poll",
    "remove",
    "--key",
    created.data.key,
    "--yes",
    "--dir",
    dataDir,
    "--city",
    cityDid,
    "--local",
    "--json",
  ]);
  expect(confirmedRemove.status).toBe(0);
  expect(JSON.parse(confirmedRemove.stdout)).toEqual({
    ok: true,
    data: { key: created.data.key, removed: true },
  });

  const afterRemoveList = runPol(["demo-poll", "list", "--dir", dataDir, "--city", cityDid, "--local", "--json"]);
  expect(afterRemoveList.status).toBe(0);
  expect(JSON.parse(afterRemoveList.stdout)).toEqual({
    ok: true,
    data: { count: 0, items: [] },
  });
}, 30_000);

test("a Workshop plugin installs, runs and disappears when disabled without editing the terminal", async () => {
  const dir = join(workDir, "device");
  const project = join(workDir, "sample");
  initPluginProject({ id: "demo-poll", dir: project });
  const source = join(project, "src/index.ts");
  writeFileSync(
    source,
    readFileSync(source, "utf8").replace(
      "    status: {",
      `    settings: {
      doc: "Read the current poll settings.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ votes: s.boolean() }),
      async run() {
        return { ok: true, data: { votes: true } };
      }
    },
    status: {`,
    ),
  );
  const bundle = await buildPluginProject({ dir: project });
  mkdirSync(dir, { recursive: true });
  const { cityDid } = await seedCityWithBuiltPlugin(dir, "demo-poll", readFileSync(bundle.outFile, "utf8"), {
    keys: { types: ["demo-poll/item"] },
  });
  const cli = client({ dir, local: true, city: cityDid });
  const tree = new TerminalTree();
  onTestFinished(() => tree.dispose());
  const s = new Session(client({ dir, local: true, city: cityDid }, tree), () => {});
  const hasPlugin = () => s.menuLabels.some((label) => label.includes("Demo Poll"));
  const menu = async (name: string) => {
    if (!s.inMenu) await s.key("tab");
    s.menu = s.menuLabels.findIndex((label) => label.includes(name));
    expect(s.menu, name).toBeGreaterThanOrEqual(0);
    await s.key("return");
  };
  const open = async (name: string) => {
    s.current.selection = s.items.findIndex((item) => item.title.includes(name));
    expect(s.current.selection, name).toBeGreaterThanOrEqual(0);
    await s.key("return");
  };
  await s.start();
  expect(hasPlugin()).toBe(false);
  const mcp = await startCommandRuntime({ profile: "mcp", dir, city: cityDid, local: true });
  onTestFinished(() => mcp.dispose({ flush: false }));
  const available = async () => (await mcp.schemas()).some((entry) => entry.app === "demo-poll");
  expect(await available()).toBe(false);
  await menu("Workshop");
  await open("Demo Poll");
  await open("Install");
  expect(s.prompt?.kind).toBe("confirm");
  await s.key("y");
  expect(hasPlugin(), s.message).toBe(true);
  expect(await available()).toBe(true);
  expect(await (await mcp.commandsOf("demo-poll"))?.status?.run({})).toMatchObject({ ok: true });
  expect((await mcp.schemas()).find((entry) => entry.app === "demo-poll")).toMatchObject({ settings: ["settings"] });
  const schema = runPol(["demo-poll", "--schema", "--dir", dir, "--city", cityDid, "--local"]);
  expect(JSON.parse(schema.stdout)).toMatchObject({ settings: ["settings"] });
  await menu("Settings");
  await open("Demo Poll");
  expect(s.items.map((item) => item.title)).toEqual(["pol demo-poll settings"]);
  await open("demo-poll settings");
  await s.key("return");
  expect(s.current.page).toMatchObject({ kind: "detail", lines: expect.arrayContaining([expect.stringContaining('"votes": true')]) });
  await menu("Demo Poll");
  await open("demo-poll create");
  await s.key("return");
  await s.key("return");
  await s.key("", "A terminal vote");
  await s.key("return");
  await s.key("x");
  await s.key("y");
  expect((await cli.call(["demo-poll", "list"])).data.items).toMatchObject([{ text: "A terminal vote" }]);
  await menu("Commands");
  await open("Demo Poll");
  await open("demo-poll status");
  await s.key("return");
  expect(s.current.page).toMatchObject({ kind: "detail", lines: expect.arrayContaining([expect.stringContaining('"count": 1')]) });
  await s.key("escape");
  await s.key("escape");
  expect(s.items.some((item) => item.title === "pol demo-poll create")).toBe(true);
  onTestFinished(s.observe());
  await cli.call(["workshop", "disable", "--app", "demo-poll"]);
  expect(await (await mcp.commandsOf("demo-poll"))?.status?.run({})).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await available()).toBe(false);
  await vi.waitFor(() => expect(hasPlugin()).toBe(false), { timeout: 8000 });
  expect(s.items.some((item) => item.title === "pol demo-poll create")).toBe(false);
  await menu("Commands");
  expect(s.items.some((item) => item.meta === "demo-poll")).toBe(false);
  await menu("Settings");
  expect(s.items.some((item) => item.meta === "demo-poll")).toBe(false);
  await cli.call(["workshop", "enable", "--app", "demo-poll"]);
  expect(await available()).toBe(true);
  expect(await (await mcp.commandsOf("demo-poll"))?.status?.run({})).toMatchObject({ ok: true });
  await vi.waitFor(
    () => {
      expect(hasPlugin()).toBe(true);
      expect(s.items.some((item) => item.meta === "demo-poll")).toBe(true);
    },
    { timeout: 8000 },
  );
  await menu("Workshop");
  await s.key("i");
  await cli.call(["workshop", "disable", "--app", "demo-poll"]);
  await vi.waitFor(
    () => {
      expect(s.items.find((item) => item.title === "Demo Poll")?.meta).toBe("Disabled");
      expect(hasPlugin()).toBe(false);
    },
    { timeout: 8000 },
  );
}, 45000);

test("help text and shell completions advertise pol plugin init|build|check", async () => {
  expect(formatMainHelp(APP_CATALOG)).toContain("pol plugin <init|build|check> [options]");
  expect(renderCompletion("bash")).toContain("init build check");
  expect(renderCompletion("zsh")).toContain("init build check");
  expect(renderCompletion("fish")).toContain("__fish_seen_subcommand_from plugin");

  const out: string[] = [];
  const err: string[] = [];
  const code = await runPluginCli(["--help"], { stdout: (l) => out.push(l), stderr: (l) => err.push(l) });
  expect(code).toBe(0);
  expect(out.join("\n")).toContain("pol plugin init <id>");
  expect(out.join("\n")).toContain("pol plugin build");
  expect(out.join("\n")).toContain("pol plugin check");

  const helpRoute = runPol(["--help", "plugin", "check"], workDir);
  expect(helpRoute.status).toBe(0);
  expect(helpRoute.stdout).toContain("pol plugin check");
});
