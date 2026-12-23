import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { compose } from "@pol/boot";
import { loadAllAppSchemas } from "@pol/bundle-cli/catalog";
import { enforcePass, parsePass } from "@pol/command/pass";
import { consumeApprovalToken, createApprovalToken } from "@pol/command/resume";
import { encodeHeld } from "@pol/contract/identity";
import { openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import { isProfileName, profiles } from "@pol/profiles";
import { base64urlEncode, bodyCid, encode, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { type CliIo, runCommandCli, runResumeCli, runSchemaCli } from "../src/command.ts";
import { runMcpCli } from "../src/mcp.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");

const SYSTEM_APPS = ["hall", "identity", "log", "notes", "passport", "push", "services", "upgrade", "vault", "workshop"] as const;
const MARKET_APPS = [
  "archive",
  "bulletin",
  "card",
  "clock",
  "curate",
  "demos",
  "echo",
  "embassy",
  "events",
  "feed",
  "garden",
  "live",
  "local",
  "plaza",
  "poap",
  "podcast",
  "podcast-r2",
  "post",
  "role",
  "sola",
  "spaces",
  "who",
  "zutalk",
] as const;
const OPS_TOOL_APPS = ["completion", "config", "host", "host-agent", "pass", "plugin", "svc"] as const;
const ALL_NON_HEALTH_APPS = [...SYSTEM_APPS, ...MARKET_APPS].sort();
const ALL_CLI_MCP_APPS = [...ALL_NON_HEALTH_APPS, ...OPS_TOOL_APPS].sort();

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
  dir = mkdtempSync(join(tmpdir(), "pol-cli-mcp-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function captureIo(overrides: { readonly readStdin?: () => string; readonly isTTY?: boolean } = {}): {
  readonly io: CliIo;
  readonly out: string[];
  readonly err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      ...(overrides.readStdin ? { readStdin: overrides.readStdin } : {}),
      isTTY: overrides.isTTY ?? false,
    },
    out,
    err,
  };
}

async function seedCoordinator(dataDir: string): Promise<{
  readonly cityDid: string;
  readonly coordDid: string;
  readonly coordSecret: Uint8Array;
}> {
  const citySecret = new Uint8Array(32).fill(7);
  const coordSecret = new Uint8Array(32).fill(9);
  const cityDid = "did:zu:city00000000000000000001";
  const coordDid = "did:zu:coord0000000000000000001";
  const citySigner = secretKeySigner(citySecret);
  const coordSigner = secretKeySigner(coordSecret);

  const kv = openNodeKeyringKv(join(dataDir, "keys-pol-keys.sqlite"));
  try {
    await kv.batch(
      [
        [
          `account:${coordDid}`,
          encodeHeld({
            did: coordDid,
            secret: coordSecret,
            saved: 1_700_000_000_000,
            used: 1_700_000_000_000,
            name: "Coordinator",
          }),
        ],
        ["current", encode(coordDid)],
      ],
      [],
    );
  } finally {
    kv.close();
  }

  const db = openNodeRecordDb(join(dataDir, "records-pol-records.sqlite"));
  try {
    const t0 = 1_700_000_000_000;
    const joinBody: ValueMap = { who: coordDid, kind: "resident", ok: true };
    const joinH = await signRecord(
      { by: coordDid, to: cityDid, type: "city/role", key: "join-1", at: t0, body: bodyCid(joinBody) },
      coordSigner,
    );
    const joinCid = recordCid(joinH);

    const admitBody: ValueMap = { who: coordDid, kind: "resident", ok: true };
    const admitH = await signRecord(
      { by: cityDid, to: cityDid, type: "city/role", key: "admit-1", at: t0 + 1, prev: [joinCid], body: bodyCid(admitBody) },
      citySigner,
    );
    const admitCid = recordCid(admitH);

    const coordBody: ValueMap = { who: coordDid, kind: "coordinator", ok: true };
    const coordH = await signRecord(
      { by: cityDid, to: cityDid, type: "city/role", key: "coord-1", at: t0 + 2, prev: [admitCid], body: bodyCid(coordBody) },
      citySigner,
    );

    const rows = [
      { h: joinH, body: joinBody },
      { h: admitH, body: admitBody },
      { h: coordH, body: coordBody },
    ];
    for (const { h, body } of rows) {
      const bBytes = encode(body);
      const bCid = bodyCid(body).toString();
      await db.putBody(bCid, bBytes);
      await db.putRecord({
        cid: recordCid(h).toString(),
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

  return { cityDid, coordDid, coordSecret };
}

test("cli and mcp profiles exist, compose cleanly, and bind zero HTTP servers", () => {
  expect(isProfileName("cli")).toBe(true);
  expect(isProfileName("mcp")).toBe(true);
  const cliComposed = compose(profiles.cli.layers);
  const mcpComposed = compose(profiles.mcp.layers);
  expect(cliComposed.rows.some((r) => r.id === "node-storage")).toBe(true);
  expect(cliComposed.rows.some((r) => r.id === "apps")).toBe(true);
  expect(cliComposed.rows.some((r) => r.id === "http")).toBe(false);
  expect(mcpComposed.rows.some((r) => r.id === "http")).toBe(false);
});

test("pol --schema and pol bulletin --schema emit valid schemas and tools without SQLite", async () => {
  const all = captureIo();
  expect(await runSchemaCli(["--schema", "--dir", dir], all.io)).toBe(0);
  const allJson = JSON.parse(all.out.join("\n")) as { apps: { app: string }[] };
  expect(allJson.apps.map((a) => a.app)).toContain("bulletin");
  expect(allJson.apps.map((a) => a.app)).toContain("identity");

  const one = captureIo();
  expect(await runSchemaCli(["bulletin", "--schema", "--dir", dir], one.io)).toBe(0);
  const oneJson = JSON.parse(one.out.join("\n")) as {
    app: string;
    commands: Record<string, { effect: string }>;
    tools: { name: string }[];
  };
  expect(oneJson.app).toBe("bulletin");
  expect(Object.keys(oneJson.commands).sort()).toEqual(["list", "post", "takeDown", "today"]);
  expect(oneJson.tools.map((t) => t.name)).toContain("bulletin.list");

  const unknown = captureIo();
  expect(await runSchemaCli(["nonexistent-app", "--schema", "--dir", dir], unknown.io)).toBe(1);
  const errJson = JSON.parse(unknown.out.join("\n")) as { ok: boolean; error: { code: string } };
  expect(errJson.ok).toBe(false);
  expect(errJson.error.code).toBe("not_found");
});

test("--dry-run validates args, schema, and pass without mutating state", async () => {
  const okRun = captureIo();
  expect(
    await runCommandCli(["bulletin", "post", "--text", "Planned notice", "--dry-run", "--local", "--json", "--dir", dir], okRun.io),
  ).toBe(0);
  const okPayload = JSON.parse(okRun.out.join("\n")) as { ok: boolean; dryRun: boolean; data: { app: string; command: string } };
  expect(okPayload.ok).toBe(true);
  expect(okPayload.dryRun).toBe(true);
  expect(okPayload.data.app).toBe("bulletin");
  expect(okPayload.data.command).toBe("post");

  const badArgs = captureIo();
  expect(await runCommandCli(["bulletin", "post", "--dry-run", "--local", "--json", "--dir", dir], badArgs.io)).toBe(1);
  const badPayload = JSON.parse(badArgs.out.join("\n")) as { ok: boolean; error: { code: string } };
  expect(badPayload.ok).toBe(false);
  expect(badPayload.error.code).toBe("invalid");

  const badFlag = captureIo();
  expect(await runCommandCli(["bulletin", "post", "--unknown-flag", "1", "--dry-run", "--local", "--json", "--dir", dir], badFlag.io)).toBe(
    2,
  );

  const readOnlyPass = JSON.stringify({ type: "cap/grant", allow: ["bulletin.list"] });
  const denied = captureIo();
  expect(
    await runCommandCli(
      ["bulletin", "post", "--text", "Blocked", "--dry-run", "--local", "--json", "--dir", dir, "--pass", readOnlyPass],
      denied.io,
    ),
  ).toBe(1);
  const deniedPayload = JSON.parse(denied.out.join("\n")) as { ok: boolean; error: { code: string; nextStep: string } };
  expect(deniedPayload.ok).toBe(false);
  expect(deniedPayload.error.code).toBe("forbidden");
  expect(deniedPayload.error.nextStep.length).toBeGreaterThan(0);
});

test("cap/grant passes verify Ed25519 signatures, scopes, expiry, and revocation", async () => {
  const issuerSecret = new Uint8Array(32).fill(11);
  const issuerSigner = secretKeySigner(issuerSecret);
  const issuerDid = "did:zu:issuer000000000000000001";
  const body: ValueMap = {
    to: "did:zu:agent0000000000000000001",
    allow: ["bulletin/list", "bulletin.today"],
    until: Date.now() + 60_000,
  };
  const header = await signRecord({ by: issuerDid, type: "cap/grant", key: "pass-1", at: Date.now(), body: bodyCid(body) }, issuerSigner);
  const encoded = `zu-pass:${base64urlEncode(encode({ header, body }))}`;
  const passFile = join(dir, "grant.pass");
  writeFileSync(passFile, encoded, { mode: 0o600 });

  const parsed = parsePass(passFile);
  expect(parsed.signed).toBe(true);
  expect(parsed.issuer).toBe(issuerDid);
  expect((await enforcePass(parsed, "bulletin", "list", "read")).ok).toBe(true);
  expect((await enforcePass(parsed, "bulletin", "today", "read")).ok).toBe(true);

  const outOfScope = await enforcePass(parsed, "bulletin", "post", "write");
  expect(outOfScope.ok).toBe(false);
  if (!outOfScope.ok) {
    expect(outOfScope.error.code).toBe("forbidden");
    expect(outOfScope.error.nextStep).toContain("bulletin.post");
  }

  const expired = await enforcePass(parsed, "bulletin", "list", "read", { now: Date.now() + 120_000 });
  expect(expired.ok).toBe(false);
  if (!expired.ok) expect(expired.error.code).toBe("forbidden");

  const revoked = await enforcePass(parsed, "bulletin", "list", "read", {
    store: { localQuery: async () => [{ body: undefined }] },
  });
  expect(revoked.ok).toBe(false);
  if (!revoked.ok) expect(revoked.error.code).toBe("forbidden");

  const tamperedHeader: ValueMap = { ...header, key: "tampered" };
  const tamperedToken = `zu-pass:${base64urlEncode(encode({ header: tamperedHeader, body }))}`;
  expect(() => parsePass(tamperedToken)).toThrow(/signature/i);

  const swappedBody: ValueMap = { allow: ["*"], until: Date.now() + 9e8 };
  const swappedToken = `zu-pass:${base64urlEncode(encode({ header, body: swappedBody }))}`;
  expect(() => parsePass(swappedToken)).toThrow(/body|cid/i);

  const jsonEnvelopeValid = JSON.stringify({
    header: { ...header, body: header.body?.toString(), sig: base64urlEncode(header.sig) },
    body,
  });
  expect(parsePass(jsonEnvelopeValid).signed).toBe(true);
  const jsonEnvelopeSwapped = JSON.stringify({
    header: { ...header, body: header.body?.toString(), sig: base64urlEncode(header.sig) },
    body: swappedBody,
  });
  expect(() => parsePass(jsonEnvelopeSwapped)).toThrow(/body|cid/i);

  const nullBodyHeader = await signRecord(
    { by: issuerDid, type: "cap/grant", key: "pass-revoked", at: Date.now(), body: null },
    issuerSigner,
  );
  const nullBodyToken = `zu-pass:${base64urlEncode(encode({ header: nullBodyHeader, body: swappedBody }))}`;
  expect(() => parsePass(nullBodyToken)).toThrow(/body|cid/i);
});

test("pass parsing and enforcement fail closed on invalid until/effects and hide unreadable file paths", async () => {
  expect(() => parsePass('{"allow":["bulletin.list"],"until":0,"effects":[]}')).toThrow();
  expect(() => parsePass('{"allow":["bulletin.list"],"until":0}')).toThrow();
  expect(() => parsePass('{"allow":["bulletin.list"],"until":-10}')).toThrow();
  expect(() => parsePass('{"allow":["bulletin.list"],"until":"never"}')).toThrow();
  expect(() => parsePass('{"allow":["bulletin.list"],"effects":[]}')).toThrow();
  expect(() => parsePass('{"allow":["bulletin.list"],"effects":["none"]}')).toThrow();
  expect(() => parsePass('{"allow":["bulletin.list"],"effects":["read","none"]}')).toThrow();

  const zeroUntil = await enforcePass({ rawDigest: "x", allow: ["bulletin.list"], until: 0, signed: false }, "bulletin", "list", "read");
  expect(zeroUntil.ok).toBe(false);
  const exactNow = Date.now();
  const equalUntil = await enforcePass(
    { rawDigest: "x", allow: ["bulletin.list"], until: exactNow, signed: false },
    "bulletin",
    "list",
    "read",
    { now: exactNow },
  );
  expect(equalUntil.ok).toBe(false);
  const emptyEffects = await enforcePass(
    { rawDigest: "x", allow: ["bulletin.list"], effects: [], signed: false },
    "bulletin",
    "list",
    "read",
  );
  expect(emptyEffects.ok).toBe(false);

  const freshDir = mkdtempSync(join(tmpdir(), "pol-cli-fresh-pass-"));
  try {
    const denied = captureIo();
    expect(
      await runCommandCli(
        [
          "bulletin",
          "post",
          "--text",
          "hack",
          "--local",
          "--json",
          "--dir",
          freshDir,
          "--pass",
          '{"type":"cap/grant","allow":["bulletin.list"]}',
        ],
        denied.io,
      ),
    ).toBe(1);
    const deniedJson = JSON.parse(denied.out.join("\n")) as { ok: boolean; error: { code: string } };
    expect(deniedJson.ok).toBe(false);
    expect(deniedJson.error.code).toBe("forbidden");
    expect(readdirSync(freshDir)).toEqual([]);

    const readOnlyEffect = captureIo();
    expect(
      await runCommandCli(
        [
          "bulletin",
          "post",
          "--text",
          "hack",
          "--local",
          "--json",
          "--dir",
          freshDir,
          "--pass",
          '{"type":"cap/grant","allow":["bulletin.*"],"effects":["read"]}',
        ],
        readOnlyEffect.io,
      ),
    ).toBe(1);
    const effectJson = JSON.parse(readOnlyEffect.out.join("\n")) as { ok: boolean; error: { code: string } };
    expect(effectJson.ok).toBe(false);
    expect(effectJson.error.code).toBe("forbidden");
    expect(readdirSync(freshDir)).toEqual([]);
  } finally {
    rmSync(freshDir, { recursive: true, force: true });
  }

  const unreadablePath = join(dir, "unreadable.pass");
  writeFileSync(unreadablePath, '{"allow":["bulletin.list"]}', { mode: 0o600 });
  chmodSync(unreadablePath, 0o000);
  try {
    let thrownMessage = "";
    try {
      parsePass(unreadablePath);
    } catch (err) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }
    expect(thrownMessage.length).toBeGreaterThan(0);
    expect(thrownMessage).not.toContain(dir);
    expect(thrownMessage).not.toContain("unreadable.pass");

    const cliDenied = captureIo();
    expect(
      await runCommandCli(["bulletin", "post", "--text", "x", "--local", "--json", "--dir", dir, "--pass", unreadablePath], cliDenied.io),
    ).toBe(1);
    const cliText = cliDenied.out.join("\n");
    const cliJson = JSON.parse(cliText) as { ok: boolean; error: { code: string } };
    expect(cliJson.ok).toBe(false);
    expect(cliJson.error.code).toBe("forbidden");
    expect(cliText).not.toContain(dir);
    expect(cliText).not.toContain("unreadable.pass");

    const localReadDenied = captureIo();
    expect(await runCommandCli(["bulletin", "list", "--local", "--json", "--dir", dir, "--pass", unreadablePath], localReadDenied.io)).toBe(
      1,
    );
    const localOut = localReadDenied.out.join("\n");
    const localJson = JSON.parse(localOut) as { ok: boolean; error: { code: string } };
    expect(localJson.ok).toBe(false);
    expect(localJson.error.code).toBe("forbidden");
    expect(localOut).not.toContain(dir);
    expect(localOut).not.toContain("unreadable.pass");
  } finally {
    chmodSync(unreadablePath, 0o600);
  }
});

test("approval tokens store at 0o600, resume once, and reject replay, tampering, and expiry", async () => {
  const { coordDid } = await seedCoordinator(dir);

  const created = createApprovalToken(dir, {
    app: "identity",
    command: "removeAccount",
    args: { did: coordDid },
    local: true,
    ttlMs: 1000,
  });
  const dirMode = lstatSync(join(dir, "approvals")).mode & 0o777;
  const secretMode = lstatSync(join(dir, "approval-secret.key")).mode & 0o777;
  const tokenFileMode = lstatSync(join(dir, "approvals", `${created.id}.json`)).mode & 0o777;
  expect(dirMode).toBe(0o700);
  expect(secretMode).toBe(0o600);
  expect(tokenFileMode).toBe(0o600);

  const tampered = consumeApprovalToken(dir, `${created.token.slice(0, -1)}X`);
  expect(tampered.ok).toBe(false);
  if (!tampered.ok) expect(tampered.error.code).toBe("forbidden");

  const expired = consumeApprovalToken(dir, created.token, created.expiresAt + 1);
  expect(expired.ok).toBe(false);
  if (!expired.ok) expect(expired.error.code).toBe("unavailable");

  const first = captureIo();
  expect(await runCommandCli(["identity", "removeAccount", "--did", coordDid, "--local", "--json", "--dir", dir], first.io)).toBe(1);
  const firstJson = JSON.parse(first.out.join("\n")) as {
    ok: boolean;
    error: { code: string };
    approval?: { token: string };
  };
  expect(firstJson.ok).toBe(false);
  expect(firstJson.error.code).toBe("needs_approval");
  expect(typeof firstJson.approval?.token).toBe("string");

  const token = firstJson.approval?.token ?? "";
  const resumed = captureIo();
  expect(await runResumeCli([token, "--dir", dir, "--json"], resumed.io)).toBe(0);
  const resumedJson = JSON.parse(resumed.out.join("\n")) as { ok: boolean; data: { did: string } };
  expect(resumedJson.ok).toBe(true);
  expect(resumedJson.data.did).toBe(coordDid);

  const replayed = captureIo();
  expect(await runResumeCli([token, "--dir", dir, "--json"], replayed.io)).toBe(1);
  const replayJson = JSON.parse(replayed.out.join("\n")) as { ok: boolean; error: { code: string } };
  expect(replayJson.ok).toBe(false);
  expect(replayJson.error.code).toBe("conflict");
});

test("bulletin local workflow posts, lists via Cordis runtime, withdraws by short code, and denies visitors", async () => {
  const { cityDid } = await seedCoordinator(dir);

  const posted = captureIo();
  expect(
    await runCommandCli(["bulletin", "post", "--text", "CLI Notice", "--local", "--json", "--dir", dir, "--city", cityDid], posted.io),
  ).toBe(0);
  const postJson = JSON.parse(posted.out.join("\n")) as {
    ok: boolean;
    data: { id: string; code: string; text: string };
  };
  expect(postJson.ok).toBe(true);
  expect(postJson.data.text).toBe("CLI Notice");
  expect(postJson.data.code.length).toBeGreaterThan(0);

  const listed = captureIo();
  expect(await runCommandCli(["bulletin", "list", "--local", "--json", "--dir", dir], listed.io)).toBe(0);
  const listJson = JSON.parse(listed.out.join("\n")) as {
    ok: boolean;
    data: { canPost: boolean; notices: { id: string; code: string; text: string }[] };
  };
  expect(listJson.ok).toBe(true);
  expect(listJson.data.canPost).toBe(true);
  expect(listJson.data.notices).toHaveLength(1);
  expect(listJson.data.notices[0]?.text).toBe("CLI Notice");
  expect(listJson.data.notices[0]?.code).toBe(postJson.data.code);

  const tookDown = captureIo();
  expect(
    await runCommandCli(
      ["bulletin", "takeDown", "--id", postJson.data.code, "--local", "--json", "--dir", dir, "--city", cityDid],
      tookDown.io,
    ),
  ).toBe(0);
  const tdJson = JSON.parse(tookDown.out.join("\n")) as { ok: boolean; data: { removed: boolean } };
  expect(tdJson.ok).toBe(true);
  expect(tdJson.data.removed).toBe(true);

  const after = captureIo();
  expect(await runCommandCli(["bulletin", "list", "--local", "--json", "--dir", dir], after.io)).toBe(0);
  const afterJson = JSON.parse(after.out.join("\n")) as { ok: boolean; data: { notices: unknown[] } };
  expect(afterJson.ok).toBe(true);
  expect(afterJson.data.notices).toHaveLength(0);

  const visitorDir = mkdtempSync(join(tmpdir(), "pol-cli-visitor-"));
  try {
    const denied = captureIo();
    expect(
      await runCommandCli(
        ["bulletin", "post", "--text", "Unauthorized", "--local", "--json", "--dir", visitorDir, "--city", cityDid],
        denied.io,
      ),
    ).toBe(1);
    const deniedJson = JSON.parse(denied.out.join("\n")) as { ok: boolean; error: { code: string } };
    expect(deniedJson.ok).toBe(false);
    expect(deniedJson.error.code).toBe("forbidden");
  } finally {
    rmSync(visitorDir, { recursive: true, force: true });
  }
});

test("stdio MCP server handles initialize, tools/list, tools/call, pass scoping, and needs_approval", async () => {
  const { cityDid, coordDid } = await seedCoordinator(dir);
  const posted = captureIo();
  expect(
    await runCommandCli(
      ["bulletin", "post", "--text", "MCP Visible Notice", "--local", "--json", "--dir", dir, "--city", cityDid],
      posted.io,
    ),
  ).toBe(0);

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const lines: string[] = [];
  let buf = "";
  stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line !== "") lines.push(line);
      nl = buf.indexOf("\n");
    }
  });

  const serverPromise = runMcpCli(["--local", "--dir", dir, "--city", cityDid], { stdin, stdout, stderr });

  const waitForCount = async (count: number): Promise<void> => {
    const start = Date.now();
    while (lines.length < count) {
      if (Date.now() - start > 10_000) throw new Error(`timed out waiting for ${count} MCP responses (got ${lines.length})`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })}\n`);
  await waitForCount(1);
  const initRes = JSON.parse(lines[0] ?? "") as { id: number; result: { capabilities: { tools: unknown } } };
  expect(initRes.id).toBe(1);
  expect(initRes.result.capabilities.tools).toBeDefined();

  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
  await waitForCount(2);
  const listRes = JSON.parse(lines[1] ?? "") as {
    id: number;
    result: { tools: { name: string; inputSchema: { type: string } }[] };
  };
  expect(listRes.id).toBe(2);
  expect(listRes.result.tools.map((t) => t.name)).toContain("bulletin.list");
  expect(listRes.result.tools.map((t) => t.name)).toContain("bulletin.post");

  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "bulletin.list", arguments: {} } })}\n`);
  await waitForCount(3);
  const callRes = JSON.parse(lines[2] ?? "") as {
    id: number;
    result: { isError: boolean; structuredContent: { ok: boolean; data: { notices: { text: string }[] } } };
  };
  expect(callRes.id).toBe(3);
  expect(callRes.result.isError).toBe(false);
  expect(callRes.result.structuredContent.ok).toBe(true);
  expect(callRes.result.structuredContent.data.notices[0]?.text).toBe("MCP Visible Notice");

  stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "identity.removeAccount", arguments: { did: coordDid } },
    })}\n`,
  );
  await waitForCount(4);
  const confirmRes = JSON.parse(lines[3] ?? "") as {
    id: number;
    result: { isError: boolean; structuredContent: { ok: boolean; error: { code: string }; approval?: { token: string } } };
  };
  expect(confirmRes.id).toBe(4);
  expect(confirmRes.result.isError).toBe(true);
  expect(confirmRes.result.structuredContent.error.code).toBe("needs_approval");
  expect(typeof confirmRes.result.structuredContent.approval?.token).toBe("string");

  stdin.end();
  expect(await serverPromise).toBe(0);
});

test("loadAllAppSchemas exposes all 33 catalog apps and pol --schema includes all operational tool suites (0 health)", async () => {
  const schemas = await loadAllAppSchemas();
  const names = schemas.map((entry) => entry.app);
  expect(schemas).toHaveLength(33);
  expect(names).toEqual(ALL_NON_HEALTH_APPS);
  expect(names.filter((name) => name === "health" || name.startsWith("health-"))).toEqual([]);

  const all = captureIo();
  expect(await runSchemaCli(["--schema", "--dir", dir], all.io)).toBe(0);
  const allJson = JSON.parse(all.out.join("\n")) as { apps: { app: string; tools: { name: string }[] }[] };
  expect(allJson.apps.map((entry) => entry.app).sort()).toEqual(ALL_CLI_MCP_APPS);

  for (const appName of ["passport", "hall", "workshop", "push", "services", "vault", "log", "upgrade", ...OPS_TOOL_APPS]) {
    const single = captureIo();
    expect(await runSchemaCli([appName, "--schema", "--dir", dir], single.io)).toBe(0);
    const singleJson = JSON.parse(single.out.join("\n")) as { app: string; tools: { name: string }[] };
    expect(singleJson.app).toBe(appName);
    expect(singleJson.tools.length).toBeGreaterThan(0);
  }
});

test("bundled CLI lists and describes the board for the signed-in coordinator", async () => {
  const { cityDid } = await seedCoordinator(dir);
  const args = ["--local", "--dir", dir, "--city", cityDid, "--json"];
  const run = (...command: string[]) => JSON.parse(execFileSync(process.execPath, [POL_BIN, ...command, ...args], { encoding: "utf8" }));
  expect(run("--list").apps).toContainEqual(expect.objectContaining({ app: "board", title: "City Board" }));
  expect(run("board", "--schema").commands.snapshot.effect).toBe("read");
  expect(run("board", "snapshot", "--city-id", cityDid, "--dry-run")).toMatchObject({ ok: true, dryRun: true });
});

test("MCP tools/list includes the board for a coordinator and tools/call executes system reads", async () => {
  const { cityDid } = await seedCoordinator(dir);

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const lines: string[] = [];
  let buf = "";
  stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line !== "") lines.push(line);
      nl = buf.indexOf("\n");
    }
  });

  const serverPromise = runMcpCli(["--local", "--dir", dir, "--city", cityDid], { stdin, stdout, stderr });

  const waitForCount = async (count: number): Promise<void> => {
    const start = Date.now();
    while (lines.length < count) {
      if (Date.now() - start > 15_000) throw new Error(`timed out waiting for ${count} MCP responses (got ${lines.length})`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })}\n`);
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
  await waitForCount(2);

  const listRes = JSON.parse(lines[1] ?? "") as {
    id: number;
    result: { tools: { name: string }[] };
  };
  const advertisedApps = [...new Set(listRes.result.tools.map((tool) => tool.name.split(".")[0] ?? ""))].sort();
  expect(advertisedApps).toEqual([...ALL_CLI_MCP_APPS, "board"].sort());

  const readCalls = [
    "hall.cities",
    "workshop.list",
    "vault.status",
    "log.query",
    "services.status",
    "passport.show",
    "push.list",
    "upgrade.status",
  ] as const;

  let nextId = 3;
  for (const toolName of readCalls) {
    const id = nextId++;
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: toolName, arguments: {} } })}\n`);
    await waitForCount(id);
    const res = JSON.parse(lines[id - 1] ?? "") as {
      id: number;
      result: { isError: boolean; structuredContent: { ok: boolean; data?: Record<string, unknown> } };
    };
    expect(res.id).toBe(id);
    expect(res.result.isError).toBe(false);
    expect(res.result.structuredContent.ok).toBe(true);
    expect(res.result.structuredContent.data).toBeDefined();
  }

  stdin.end();
  expect(await serverPromise).toBe(0);
});

test("built pol.mjs executes one-shot vault status, log query, and full --schema cleanly", () => {
  const schemaOut = execFileSync(process.execPath, [POL_BIN, "--schema", "--dir", dir], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  const schemaJson = JSON.parse(schemaOut) as { apps: { app: string }[] };
  expect(schemaJson.apps.map((entry) => entry.app).sort()).toEqual(ALL_CLI_MCP_APPS);

  const vaultOut = execFileSync(process.execPath, [POL_BIN, "vault", "status", "--local", "--json", "--dir", dir], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  const vaultJson = JSON.parse(vaultOut) as { ok: boolean; data: { entries: number; records: number } };
  expect(vaultJson.ok).toBe(true);
  expect(typeof vaultJson.data.entries).toBe("number");
  expect(typeof vaultJson.data.records).toBe("number");

  const logOut = execFileSync(process.execPath, [POL_BIN, "log", "query", "--local", "--json", "--dir", dir], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  const logJson = JSON.parse(logOut) as { ok: boolean; data: { total: number; records: unknown[] } };
  expect(logJson.ok).toBe(true);
  expect(logJson.data.total).toBe(0);
  expect(logJson.data.records).toEqual([]);
});

test("MCP tools advertise _idempotencyKey on write tools and deduplicate or reject conflicting write retries", async () => {
  const { cityDid } = await seedCoordinator(dir);

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const lines: string[] = [];
  let buf = "";
  stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line !== "") lines.push(line);
      nl = buf.indexOf("\n");
    }
  });

  const serverPromise = runMcpCli(["--local", "--dir", dir, "--city", cityDid], { stdin, stdout, stderr });

  const waitForCount = async (count: number): Promise<void> => {
    const start = Date.now();
    while (lines.length < count) {
      if (Date.now() - start > 15_000) throw new Error(`timed out waiting for ${count} MCP responses (got ${lines.length})`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })}\n`);
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
  await waitForCount(2);

  const listRes = JSON.parse(lines[1] ?? "") as {
    result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] };
  };
  const writeTool = listRes.result.tools.find((tool) => tool.name === "notes.write");
  const readTool = listRes.result.tools.find((tool) => tool.name === "notes.list");
  expect(writeTool?.inputSchema.properties?._idempotencyKey).toBeDefined();
  expect(readTool?.inputSchema.properties?._idempotencyKey).toBeUndefined();

  const sendCall = async (id: number, name: string, args: Record<string, unknown>) => {
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
    await waitForCount(id);
    return JSON.parse(lines[id - 1] ?? "") as {
      result: { isError: boolean; structuredContent: { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } };
    };
  };

  const first = await sendCall(3, "notes.write", { text: "hi", _idempotencyKey: "mcp-k1" });
  expect(first.result.isError).toBe(false);
  expect(first.result.structuredContent).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

  const replay = await sendCall(4, "notes.write", { text: "hi", idempotencyKey: "mcp-k1" });
  expect(replay.result.isError).toBe(false);
  expect(replay.result.structuredContent).toEqual(first.result.structuredContent);

  const conflict = await sendCall(5, "notes.write", { text: "changed", _idempotencyKey: "mcp-k1" });
  expect(conflict.result.isError).toBe(true);
  expect(conflict.result.structuredContent.error?.code).toBe("conflict");

  const blank = await sendCall(6, "notes.write", { text: "hi", _idempotencyKey: "  " });
  expect(blank.result.isError).toBe(true);
  expect(blank.result.structuredContent.error?.code).toBe("invalid");

  const listed = await sendCall(7, "notes.list", {});
  expect(listed.result.isError).toBe(false);
  expect((listed.result.structuredContent.data as { notes: unknown[] }).notes).toHaveLength(1);

  const key = first.result.structuredContent.data?.key;
  const byKey = await sendCall(8, "notes.get", { key });
  expect(byKey.result.structuredContent).toMatchObject({ ok: true, data: { note: { key, text: "hi" } } });
  const pending = await sendCall(9, "notes.remove", { key });
  expect(pending.result.structuredContent).toMatchObject({ ok: false, error: { code: "needs_approval" } });
  const filtered = await sendCall(10, "notes.list", { query: "HI" });
  expect(filtered.result.structuredContent).toEqual(listed.result.structuredContent);

  stdin.end();
  expect(await serverPromise).toBe(0);
});
