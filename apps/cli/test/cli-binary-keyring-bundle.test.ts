import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runAgentCli } from "@pol/command/agent";
import { CliUsageError, coerceJsonInput, parseCommandFlags } from "@pol/command/args";
import { formatHumanData, formatTable } from "@pol/command/format";
import { normalizeForJson, stringifyJson } from "@pol/command/json-codec";
import { loadDefaultKeyringIdentity } from "@pol/command/keyring-auth";
import { runSvcCli } from "@pol/command/svc";
import { encodeHeld } from "@pol/contract/identity";
import { LISTING_TYPE, listingBody } from "@pol/contract/market";
import { streamAgentView } from "@pol/device/agent-watch";
import { openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import {
  base64urlDecode,
  base64urlEncode,
  bodyCid,
  Cid,
  decode,
  encode,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { runCommandCli } from "../src/command.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");
const MAIN_SRC = join(REPO_ROOT, "apps", "cli", "src", "main.ts");

function extractAuthDid(header: string | null | undefined): string | undefined {
  if (!header?.startsWith("Zu ")) return undefined;
  const decoded = decode(base64urlDecode(header.slice(3))) as ValueMap;
  return typeof decoded.by === "string" ? decoded.by : undefined;
}

function runPol(
  args: readonly string[],
  opts?: { readonly env?: Readonly<Record<string, string>>; readonly input?: string },
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [POL_BIN, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: opts?.env ? { ...process.env, ...opts.env } : process.env,
    ...(opts?.input !== undefined ? { input: opts.input } : {}),
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function buildChessWorkerBundle(cityDid: string): string {
  return `(require) => {
    const { PAGE_SERVICES, declareTypes, defineCommands, definePage, s, ui } = require("@pol/app-kit");
    return {
      name: "chess",
      inject: PAGE_SERVICES,
      grants: { keys: { types: ["chess/move"] } },
      types: declareTypes([{ type: "chess/move", word: "Chess move", reach: "public", growth: "event" }]),
      commands() {
        return defineCommands({
          move: {
            doc: "Record a signed chess move in the city.",
            effect: "write",
            args: s.object({
              game: s.doc(s.text(64), "Game identifier"),
              from: s.doc(s.text(8), "Origin square"),
              to: s.doc(s.text(8), "Destination square"),
            }),
            async run({ game, from, to }) {
              return { ok: true, data: { game, from, to, city: "${cityDid}" } };
            },
          },
          list: {
            doc: "List recorded chess moves in the city.",
            effect: "read",
            args: s.object({}),
            async run() {
              return { ok: true, data: { moves: [] } };
            },
          },
        });
      },
      apply(ctx) {
        definePage(ctx, {
          state: {},
          render: () => ui.page({ title: "Chess" }, ui.prose("Over the board")),
        });
      },
    };
  }`;
}

async function seedInstalledThirdPartyChess(dataDir: string): Promise<{ readonly cityDid: string }> {
  const citySecret = new Uint8Array(32).fill(11);
  const residentSecret = new Uint8Array(32).fill(22);
  const publisherSecret = new Uint8Array(32).fill(33);
  const cityDid = "did:zu:citymarket00000000000001";
  const residentDid = "did:zu:resident0000000000000001";
  const publisherDid = "did:zu:publisher000000000000001";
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
            name: "Player",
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

    const chessBody = listingBody({
      name: "chess",
      title: "City Chess",
      summary: "Play signed correspondence chess in the city",
      version: "1.0.0",
      code: buildChessWorkerBundle(cityDid),
      grants: { keys: { types: ["chess/move"] } },
    });
    const chessH = await signRecord(
      { by: publisherDid, to: cityDid, type: LISTING_TYPE, key: "chess", at: t0 + 4, body: bodyCid(chessBody) },
      publisherSigner,
    );
    const chessCid = recordCid(chessH);

    const rows = [
      { cid: joinResCid, h: joinResH, body: joinResBody },
      { cid: admitResCid, h: admitResH, body: admitResBody },
      { cid: joinPubCid, h: joinPubH, body: joinPubBody },
      { cid: admitPubCid, h: admitPubH, body: admitPubBody },
      { cid: chessCid, h: chessH, body: chessBody },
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

  return { cityDid };
}

beforeAll(() => {
  if (!existsSync(POL_BIN)) {
    execFileSync(join(REPO_ROOT, "node_modules", ".bin", "rolldown"), ["-c", "apps/cli/rolldown.config.mjs"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
}, 60_000);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-io-keyring-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("json-codec encodes Uint8Array as base64url, bigint safely, and Cid as string", () => {
  const rawBytes = new Uint8Array([0x3a, 0xa2, 0x00, 0xff, 0x10, 0x7f]);
  const view = new Uint16Array([0x0102, 0x0304]);
  const cid = bodyCid({ hello: "world" });
  const safeBig = 42n;
  const hugeBig = 9007199254740993123456789n;
  const stamp = new Date("2026-01-02T03:04:05.000Z");

  const payload = {
    bytes: rawBytes,
    view,
    cid,
    safeBig,
    hugeBig,
    stamp,
    omitted: undefined,
    nested: [rawBytes, { innerCid: cid, innerBig: hugeBig }],
  };

  const json = stringifyJson(payload);
  expect(json).not.toContain('"0":58');
  expect(json).not.toContain("$link");
  const parsed = JSON.parse(json) as {
    bytes: string;
    view: string;
    cid: string;
    safeBig: number;
    hugeBig: string;
    stamp: string;
    omitted?: unknown;
    nested: [string, { innerCid: string; innerBig: string }];
  };

  expect(parsed.bytes).toBe(base64urlEncode(rawBytes));
  expect(Array.from(base64urlDecode(parsed.bytes))).toEqual(Array.from(rawBytes));
  expect(parsed.view).toBe(base64urlEncode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)));
  expect(parsed.cid).toBe(cid.toString());
  expect(Cid.parse(parsed.cid).equals(cid)).toBe(true);
  expect(parsed.safeBig).toBe(42);
  expect(parsed.hugeBig).toBe("9007199254740993123456789");
  expect(parsed.stamp).toBe("2026-01-02T03:04:05.000Z");
  expect(Object.hasOwn(parsed, "omitted")).toBe(false);
  expect(parsed.nested[0]).toBe(base64urlEncode(rawBytes));
  expect(parsed.nested[1].innerCid).toBe(cid.toString());
  expect(parsed.nested[1].innerBig).toBe("9007199254740993123456789");
  expect(normalizeForJson(undefined)).toBeUndefined();
  expect(stringifyJson(undefined)).toBe("null");
});

test("vault exportCar --out + importCar --bytes @file binary roundtrip and --json base64url roundtrip", () => {
  const srcDir = join(dir, "src");
  mkdirSync(srcDir, { recursive: true });

  const cityDid = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const created = runPol(["identity", "create", "--local", "--dir", srcDir, "--city", cityDid, "--json"]);
  expect(created.status, created.stderr).toBe(0);

  const wrote = runPol([
    "notes",
    "write",
    "--local",
    "--dir",
    srcDir,
    "--city",
    cityDid,
    "--text",
    "Backup binary roundtrip note",
    "--json",
  ]);
  expect(wrote.status, wrote.stderr).toBe(0);

  const carPath = join(dir, "backup.car");
  const exportedFile = runPol(["vault", "exportCar", "--local", "--dir", srcDir, "--city", cityDid, "--out", carPath, "--json"]);
  expect(exportedFile.status, exportedFile.stderr).toBe(0);
  const exportMeta = JSON.parse(exportedFile.stdout) as { ok: boolean; data: { writtenFile: string; byteLength: number } };
  expect(exportMeta.ok).toBe(true);
  expect(exportMeta.data.writtenFile).toBe(carPath);
  expect(exportMeta.data.byteLength).toBeGreaterThan(0);

  const diskBytes = new Uint8Array(readFileSync(carPath));
  expect(diskBytes.byteLength).toBe(exportMeta.data.byteLength);

  const exportedJson = runPol(["vault", "exportCar", "--local", "--dir", srcDir, "--city", cityDid, "--json"]);
  expect(exportedJson.status, exportedJson.stderr).toBe(0);
  expect(exportedJson.stdout).not.toContain('"0":');
  const exportPayload = JSON.parse(exportedJson.stdout) as { ok: boolean; data: { bytes: string; byteLength: number } };
  expect(exportPayload.ok).toBe(true);
  expect(typeof exportPayload.data.bytes).toBe("string");
  const jsonDecodedBytes = base64urlDecode(exportPayload.data.bytes);
  expect(jsonDecodedBytes.byteLength).toBe(exportPayload.data.byteLength);
  expect(jsonDecodedBytes.byteLength).toBe(diskBytes.byteLength);
  expect(Array.from(jsonDecodedBytes.subarray(0, 6))).toEqual(Array.from(diskBytes.subarray(0, 6)));

  const previewFile = runPol([
    "vault",
    "previewArchive",
    "--local",
    "--dir",
    srcDir,
    "--city",
    cityDid,
    "--bytes",
    `@${carPath}`,
    "--json",
  ]);
  expect(previewFile.status, previewFile.stderr).toBe(0);
  expect((JSON.parse(previewFile.stdout) as { ok: boolean; data: { totalItems: number } }).data.totalItems).toBeGreaterThan(0);
  const previewJson = runPol([
    "vault",
    "previewArchive",
    "--local",
    "--dir",
    srcDir,
    "--city",
    cityDid,
    "--bytes",
    exportPayload.data.bytes,
    "--json",
  ]);
  expect(previewJson.status, previewJson.stderr).toBe(0);
  expect((JSON.parse(previewJson.stdout) as { ok: boolean; data: { totalItems: number } }).data.totalItems).toBeGreaterThan(0);

  const importedFromFile = runPol([
    "vault",
    "importCar",
    "--local",
    "--dir",
    srcDir,
    "--city",
    cityDid,
    "--bytes",
    `@${carPath}`,
    "--json",
  ]);
  expect(importedFromFile.status, importedFromFile.stderr).toBe(0);
  const importFileRes = JSON.parse(importedFromFile.stdout) as {
    ok: boolean;
    data: { format: string; recordsKept: number; recordsHeld: number; refused: unknown[] };
  };
  expect(importFileRes.ok).toBe(true);
  expect(importFileRes.data.format).toBe("car");
  expect(importFileRes.data.refused).toEqual([]);
  expect(importFileRes.data.recordsKept + importFileRes.data.recordsHeld).toBeGreaterThan(0);

  const importedFromBase64 = runPol([
    "vault",
    "importCar",
    "--local",
    "--dir",
    srcDir,
    "--city",
    cityDid,
    "--input",
    JSON.stringify({ bytes: exportPayload.data.bytes }),
    "--json",
  ]);
  expect(importedFromBase64.status, importedFromBase64.stderr).toBe(0);
  const importJsonRes = JSON.parse(importedFromBase64.stdout) as {
    ok: boolean;
    data: { format: string; recordsKept: number; recordsHeld: number; refused: unknown[] };
  };
  expect(importJsonRes.ok).toBe(true);
  expect(importJsonRes.data.format).toBe("car");
  expect(importJsonRes.data.refused).toEqual([]);
  expect(importJsonRes.data.recordsKept + importJsonRes.data.recordsHeld).toBeGreaterThan(0);
}, 30_000);

test("@file reads only bytes fields and existing code files, never normal string fields like @alice", () => {
  const existingTextFile = join(dir, "alice");
  writeFileSync(existingTextFile, "SECRET FILE CONTENTS", "utf8");
  const bundleFile = join(dir, "plugin.js");
  writeFileSync(bundleFile, "export default { ok: true };\n", "utf8");
  const binFile = join(dir, "sample.bin");
  writeFileSync(binFile, new Uint8Array([1, 2, 3, 250, 255]));
  const linkPath = join(dir, "symlink.bin");
  symlinkSync(binFile, linkPath);

  const schema = {
    type: "map" as const,
    fields: {
      body: { type: "string" as const },
      handle: { type: "string" as const },
      code: { type: "string" as const },
      bytes: { type: "bytes" as const },
    },
  };

  const parsed = parseCommandFlags(
    ["--body", `@${existingTextFile}`, "--handle", "@alice", "--code", `@${bundleFile}`, "--bytes", `@${binFile}`],
    schema,
  );
  expect(parsed.body).toBe(`@${existingTextFile}`);
  expect(parsed.handle).toBe("@alice");
  expect(parsed.code).toBe("export default { ok: true };\n");
  expect(parsed.bytes).toBeInstanceOf(Uint8Array);
  expect(Array.from(parsed.bytes as Uint8Array)).toEqual([1, 2, 3, 250, 255]);

  const missingCode = parseCommandFlags(["--code", `@${join(dir, "does-not-exist.js")}`], schema);
  expect(missingCode.code).toBe(`@${join(dir, "does-not-exist.js")}`);

  expect(() => parseCommandFlags(["--bytes", `@${linkPath}`], schema)).toThrow(CliUsageError);
  expect(() => parseCommandFlags(["--code", `@${linkPath}`], schema)).toThrow(CliUsageError);
  expect(() => parseCommandFlags(["--bytes", `@${join(dir, "missing.bin")}`], schema)).toThrow(CliUsageError);

  const coerced = coerceJsonInput({ bytes: base64urlEncode(new Uint8Array([9, 8, 7])) }, schema);
  expect(Array.from(coerced.bytes as Uint8Array)).toEqual([9, 8, 7]);

  const noteDir = join(dir, "note-at");
  mkdirSync(noteDir, { recursive: true });
  expect(runPol(["identity", "create", "--local", "--dir", noteDir, "--json"]).status).toBe(0);
  const wroteAt = runPol(["notes", "write", "--local", "--dir", noteDir, "--text", `@${existingTextFile}`, "--json"]);
  expect(wroteAt.status, wroteAt.stderr).toBe(0);
  const listed = runPol(["notes", "list", "--local", "--dir", noteDir, "--json"]);
  expect(listed.status, listed.stderr).toBe(0);
  expect(listed.stdout).toContain(`@${existingTextFile}`);
  expect(listed.stdout).not.toContain("SECRET FILE CONTENTS");
}, 20_000);

test("non-TTY formatting preserves >56-char values without truncation and formats Cid cleanly", async () => {
  const longDid = "did:zu:very-long-identifier-0123456789abcdefghijklmnopqrstuvwxyz-end";
  const longUrl = "https://zuchiangmai.com/records/bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
  const cid = bodyCid({ title: "full" });
  expect(longDid.length).toBeGreaterThan(56);
  expect(longUrl.length).toBeGreaterThan(56);

  const nonTtyTable = formatTable([{ did: longDid, url: longUrl, cid }]);
  expect(nonTtyTable).toContain(longDid);
  expect(nonTtyTable).toContain(longUrl);
  expect(nonTtyTable).toContain(cid.toString());
  expect(nonTtyTable).not.toContain("…");

  const ttyTable = formatTable([{ did: longDid }], { truncate: true });
  expect(ttyTable).not.toContain(longDid);
  expect(ttyTable).toContain("…");

  const humanCid = formatHumanData({ id: cid, count: 9007199254740993n });
  expect(humanCid).toContain(cid.toString());
  expect(humanCid).toContain("9007199254740993");

  const outLines: string[] = [];
  const noteDir = join(dir, "nontty-cli");
  mkdirSync(noteDir, { recursive: true });
  expect(await runCommandCli(["identity", "create", "--local", "--dir", noteDir, "--json"], { stdout: () => {}, stderr: () => {} })).toBe(
    0,
  );
  expect(
    await runCommandCli(["notes", "write", "--local", "--dir", noteDir, "--text", longUrl, "--json"], {
      stdout: () => {},
      stderr: () => {},
    }),
  ).toBe(0);
  const code = await runCommandCli(["notes", "list", "--local", "--dir", noteDir], {
    stdout: (line) => outLines.push(line),
    stderr: () => {},
    stdoutIsTTY: false,
  });
  expect(code).toBe(0);
  expect(outLines.join("\n")).toContain(longUrl);
  expect(outLines.join("\n")).not.toContain("…");
}, 20_000);

test("keyring-auth loads device SQLite unlocked identity for pol svc and pol agent with --key-file precedence and clean degradation", async () => {
  const emptyDir = join(dir, "empty-keyring");
  mkdirSync(emptyDir, { recursive: true });
  expect(await loadDefaultKeyringIdentity(emptyDir)).toBeUndefined();

  const brokenDir = join(dir, "broken-keyring");
  mkdirSync(brokenDir, { recursive: true });
  writeFileSync(join(brokenDir, "keys-pol-keys.sqlite"), "not-a-sqlite-database", "utf8");
  expect(await loadDefaultKeyringIdentity(brokenDir)).toBeUndefined();

  const signedOutDir = join(dir, "signed-out");
  mkdirSync(signedOutDir, { recursive: true });
  const kvOut = openNodeKeyringKv(join(signedOutDir, "keys-pol-keys.sqlite"));
  try {
    await kvOut.put(
      "account:did:zu:signedout000000000000001",
      encodeHeld({ did: "did:zu:signedout000000000000001", secret: randomSecretKey(), saved: 1, used: 1 }),
    );
  } finally {
    kvOut.close();
  }
  expect(await loadDefaultKeyringIdentity(signedOutDir)).toBeUndefined();

  const activeDir = join(dir, "active-keyring");
  mkdirSync(activeDir, { recursive: true });
  const activeDid = "did:zu:keyringuser00000000000001";
  const activeSecret = randomSecretKey();
  const kvActive = openNodeKeyringKv(join(activeDir, "keys-pol-keys.sqlite"));
  try {
    await kvActive.batch(
      [
        [`account:${activeDid}`, encodeHeld({ did: activeDid, secret: activeSecret, saved: 1, used: 1 })],
        ["current", encode(activeDid)],
      ],
      [],
    );
  } finally {
    kvActive.close();
  }

  const loaded = await loadDefaultKeyringIdentity(activeDir);
  expect(loaded?.did).toBe(activeDid);
  expect(Array.from(loaded?.secret ?? [])).toEqual(Array.from(activeSecret));

  const svcHeaders: (string | null)[] = [];
  const svcOut: string[] = [];
  const svcCode = await runSvcCli(["list", "--host", "http://127.0.0.1:9999", "--dir", activeDir, "--json"], {
    stdout: (line) => svcOut.push(line),
    stderr: () => {},
    fetch: async (_input, init) => {
      const headers = new Headers(init?.headers);
      svcHeaders.push(headers.get("authorization"));
      return new Response(Buffer.from(encode({ svcs: {}, blocks: {} })), {
        status: 200,
        headers: { "content-type": "application/cbor" },
      });
    },
  });
  expect(svcCode).toBe(0);
  expect(svcHeaders.length).toBe(1);
  expect(svcHeaders[0]).toMatch(/^Zu /);
  expect(extractAuthDid(svcHeaders[0])).toBe(activeDid);

  const overrideDid = "did:zu:explicitkeyfile0000000001";
  const overrideKeyPath = join(dir, "override.key.json");
  writeFileSync(overrideKeyPath, JSON.stringify({ did: overrideDid, secret: toHex(randomSecretKey()) }), "utf8");

  const overrideHeaders: (string | null)[] = [];
  const overrideCode = await runSvcCli(
    ["list", "--host", "http://127.0.0.1:9999", "--dir", activeDir, "--key-file", overrideKeyPath, "--json"],
    {
      stdout: () => {},
      stderr: () => {},
      fetch: async (_input, init) => {
        const headers = new Headers(init?.headers);
        overrideHeaders.push(headers.get("authorization"));
        return new Response(Buffer.from(encode({ svcs: {}, blocks: {} })), {
          status: 200,
          headers: { "content-type": "application/cbor" },
        });
      },
    },
  );
  expect(overrideCode).toBe(0);
  expect(extractAuthDid(overrideHeaders[0])).toBe(overrideDid);

  const fallbackHeaders: (string | null)[] = [];
  const fallbackCode = await runSvcCli(["list", "--host", "http://127.0.0.1:9999", "--dir", activeDir, "--json"], {
    stdout: () => {},
    stderr: () => {},
    fetch: async (_input, init) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization");
      fallbackHeaders.push(auth);
      if (auth) {
        return new Response(Buffer.from(encode({ err: "deny", message: "unknown did" })), {
          status: 401,
          headers: { "content-type": "application/cbor" },
        });
      }
      return new Response(Buffer.from(encode({ svcs: {}, blocks: {} })), {
        status: 200,
        headers: { "content-type": "application/cbor" },
      });
    },
  });
  expect(fallbackCode).toBe(0);
  expect(extractAuthDid(fallbackHeaders[0])).toBe(activeDid);
  expect(fallbackHeaders[1]).toBeNull();

  const agentHeaders: (string | null)[] = [];
  const agentOut: string[] = [];
  const agentCode = await runAgentCli(["list", "--host", "http://127.0.0.1:9999", "--dir", activeDir, "--json"], {
    stdout: (line) => agentOut.push(line),
    stderr: () => {},
    fetch: async (_input, init) => {
      const headers = new Headers(init?.headers);
      agentHeaders.push(headers.get("authorization"));
      return new Response(Buffer.from(encode({ threads: [] })), {
        status: 200,
        headers: { "content-type": "application/cbor" },
      });
    },
  });
  expect(agentCode).toBe(0);
  expect(agentHeaders.length).toBe(1);
  expect(agentHeaders[0]).toMatch(/^Zu /);
  expect(extractAuthDid(agentHeaders[0])).toBe(activeDid);
  expect(JSON.parse(agentOut[0] ?? "{}")).toEqual({ jobs: [] });

  const watchHeaders: (string | null)[] = [];
  const watchOut: string[] = [];
  const denied = await runAgentCli(
    ["watch", "--host", "http://127.0.0.1:9999", "--job", "j", "--dir", activeDir, "--json"],
    {
      stdout: (line) => watchOut.push(line),
      stderr: (line) => watchOut.push(line),
      fetch: async (_input, init) => {
        watchHeaders.push(new Headers(init?.headers).get("authorization"));
        return new Response(null, { status: 401 });
      },
    },
    streamAgentView,
  );
  expect(denied).toBe(1);
  expect(watchHeaders).toHaveLength(1);
  expect(extractAuthDid(watchHeaders[0])).toBe(activeDid);
  expect(JSON.parse(watchOut[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "forbidden", retryable: false } });

  const anonHeaders: (string | null)[] = [];
  const anonCode = await runAgentCli(["list", "--host", "http://127.0.0.1:9999", "--dir", emptyDir, "--json"], {
    stdout: () => {},
    stderr: () => {},
    fetch: async (_input, init) => {
      const headers = new Headers(init?.headers);
      anonHeaders.push(headers.get("authorization"));
      return new Response(Buffer.from(encode({ threads: [] })), {
        status: 200,
        headers: { "content-type": "application/cbor" },
      });
    },
  });
  expect(anonCode).toBe(0);
  expect(anonHeaders).toEqual([null]);
});

test("installed dynamic workshop plugins appear in pol --list and pol [<app>] --schema", async () => {
  const marketDir = join(dir, "market");
  mkdirSync(marketDir, { recursive: true });
  const seeded = await seedInstalledThirdPartyChess(marketDir);

  const installRes = runPol([
    "workshop",
    "install",
    "--app",
    "chess",
    "--dir",
    marketDir,
    "--city",
    seeded.cityDid,
    "--local",
    "--yes",
    "--json",
  ]);
  expect(installRes.status, installRes.stderr || installRes.stdout).toBe(0);

  const listJsonRes = runPol(["--list", "--dir", marketDir, "--city", seeded.cityDid, "--json"]);
  expect(listJsonRes.status, listJsonRes.stderr).toBe(0);
  const listJson = JSON.parse(listJsonRes.stdout) as { apps: readonly { app: string; group: string; title: string }[] };
  expect(listJson.apps.some((a) => a.app === "chess" && a.group === "market")).toBe(true);
  expect(listJson.apps.some((a) => a.app === "notes" && a.group === "system")).toBe(true);
  const noPlugins = runPol(["--list", "--dir", join(dir, "empty"), "--json"]);
  expect(noPlugins.status, noPlugins.stderr).toBe(0);
  const baseline = JSON.parse(noPlugins.stdout) as { apps: { app: string }[] };
  expect(listJson.apps.map((app) => app.app).sort()).toEqual([...baseline.apps.map((app) => app.app), "chess"].sort());
  const candidates = (...words: string[]) => {
    const result = runPol(["completion", "--candidates"], { input: ["--dir", marketDir, "--city", seeded.cityDid, ...words].join("\0") });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim().split("\n");
  };
  expect(candidates()).toContain("chess");
  expect(candidates("chess")).toContain("move");
  expect(candidates("chess", "move")).toContain("--game");
  const help = runPol(["--help", "--dir", marketDir, "--city", seeded.cityDid]);
  expect(help.status, help.stderr).toBe(0);
  expect(help.stdout).toContain("chess");
  const commandHelp = runPol(["--dir", marketDir, "--city", seeded.cityDid, "--help", "chess", "move"]);
  expect(commandHelp.status, commandHelp.stderr).toBe(0);
  expect(commandHelp.stdout).toContain("--game");

  const listHumanRes = runPol(["--dir", marketDir, "--city", seeded.cityDid, "--list"]);
  expect(listHumanRes.status, listHumanRes.stderr).toBe(0);
  expect(listHumanRes.stdout).toContain("chess");
  expect(listHumanRes.stdout).toContain("Market Apps");

  const allSchemaRes = runPol(["--schema", "--dir", marketDir, "--city", seeded.cityDid]);
  expect(allSchemaRes.status, allSchemaRes.stderr).toBe(0);
  const allSchema = JSON.parse(allSchemaRes.stdout) as { apps: readonly { app: string; commands: Record<string, unknown> }[] };
  const chessInAll = allSchema.apps.find((a) => a.app === "chess");
  expect(chessInAll).toBeDefined();
  expect(Object.keys(chessInAll?.commands ?? {})).toEqual(expect.arrayContaining(["move", "list"]));

  const oneSchemaRes = runPol(["chess", "--schema", "--dir", marketDir, "--city", seeded.cityDid]);
  expect(oneSchemaRes.status, oneSchemaRes.stderr).toBe(0);
  const oneSchema = JSON.parse(oneSchemaRes.stdout) as { app: string; commands: Record<string, unknown>; tools: unknown[] };
  expect(oneSchema.app).toBe("chess");
  expect(Object.keys(oneSchema.commands)).toEqual(expect.arrayContaining(["move", "list"]));
  expect(oneSchema.tools.length).toBeGreaterThanOrEqual(2);

  const typoSchemaRes = runPol(["ches", "--schema", "--dir", marketDir, "--city", seeded.cityDid]);
  expect(typoSchemaRes.status).toBe(1);
  const typoJson = JSON.parse(typoSchemaRes.stdout) as { ok: boolean; error: { nextStep: string } };
  expect(typoJson.ok).toBe(false);
  expect(typoJson.error.nextStep).toContain('Did you mean "pol chess --schema"?');
  const disabled = runPol([
    "workshop",
    "disable",
    "--app",
    "chess",
    "--dir",
    marketDir,
    "--city",
    seeded.cityDid,
    "--local",
    "--yes",
    "--json",
  ]);
  expect(disabled.status, disabled.stderr || disabled.stdout).toBe(0);
  expect(candidates()).not.toContain("chess");
  expect(candidates("chess")).not.toContain("move");
}, 30_000);

test("built CLI entry bundle apps/cli/dist/pol.mjs stays <= 30 kB and main.ts keeps heavy modules cold", () => {
  expect(existsSync(POL_BIN)).toBe(true);
  const sizeBytes = statSync(POL_BIN).size;
  expect(sizeBytes).toBeLessThanOrEqual(30 * 1024);

  const mainSource = readFileSync(MAIN_SRC, "utf8");
  expect(mainSource).toContain('from "@pol/command/suggest"');
  expect(mainSource).not.toMatch(
    /^import\s.*from\s+["']@pol\/command(?:\/(?:args|json-codec|pass|resume|service|agent|svc|host-ops|plugin-dev|completion|keyring-auth|cli-tools))?["']/m,
  );
  expect(mainSource).not.toMatch(/^import\s.*from\s+["']\.\/(?:agent|svc|host-ops|plugin-dev|completion|keyring-auth)\.ts["']/m);
  expect(mainSource).not.toMatch(/^import\s.*from\s+["']@pol\/zu["']/m);
});
