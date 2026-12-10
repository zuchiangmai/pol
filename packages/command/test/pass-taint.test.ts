import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { buildCliModules } from "@pol/bundle-cli/modules";
import { profiles } from "@pol/profiles";
import {
  base64urlEncode,
  bodyCid,
  CAP_GRANT_TYPE,
  encode,
  multikeyToDidKey,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { afterEach, describe, expect, test } from "vitest";
import type { CliIo } from "../src/cli-runner.ts";
import { ASSISTANT_CREDENTIAL_TYPE, DAEMON_BROKER_TYPE, enforcePass, parsePass, passAllows } from "../src/pass.ts";
import {
  createPassCommands,
  DAEMON_BROKERS_FILE,
  readDaemonBrokerGrants,
  verifyDaemonBrokerToken,
  writeDaemonBrokerGrants,
} from "../src/pass-ops.ts";
import { extractPrivateScopeFromArgs, extractPrivateScopeFromOutput, isPrivateMeRecordType, McpSessionTaint } from "../src/taint.ts";

function localDeviceOverlay(dir: string, cityDid: string): Layer {
  return {
    source: "test-local-device",
    patches: [
      { op: "disabled", id: "sync", disabled: true },
      { op: "disabled", id: "host", disabled: true },
      { op: "config", id: "node-storage", config: { dir } },
      { op: "config", id: "city", config: { city: cityDid, label: "Test City" } },
      { op: "config", id: "commands", config: { dir, city: cityDid, local: true, target: "" } },
      { op: "config", id: "app-identity", config: { city: cityDid, local: true, registerUpgrade: true } },
    ],
  };
}

function captureCliIo(isTTY = false): { readonly io: CliIo; readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      isTTY,
      stdoutIsTTY: isTTY,
    },
  };
}

describe("Canonical cap/grant passes, standalone credentials, broker registry, approval invariants, and MCP taint", () => {
  const tempDirs: string[] = [];
  let app: App | undefined;

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("parsePass aligns with canonical cap/grant who/can/end/to while preserving legacy allow/until compatibility", async () => {
    const giverSigner = secretKeySigner(randomSecretKey());
    const holderSecret = randomSecretKey();
    const holderSigner = secretKeySigner(holderSecret);
    const holderDid = multikeyToDidKey(holderSigner.pub);
    const giverDid = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
    const cityDid = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
    const endMs = 1_899_000_000_000;

    const body: ValueMap = {
      who: holderDid,
      can: ["stt/start", "agent/*"],
      end: endMs,
    };
    const header = await signRecord(
      {
        by: giverDid,
        to: cityDid,
        type: CAP_GRANT_TYPE,
        key: "grant-canonical-1",
        at: 1_750_000_000_000,
        body: bodyCid(body),
      },
      giverSigner,
    );
    const expectedCapCid = recordCid(header).toString();
    const token = `zu-pass:${base64urlEncode(encode({ header, body }))}`;
    const parsed = parsePass(token);

    expect(parsed.signed).toBe(true);
    expect(parsed.issuer).toBe(giverDid);
    expect(parsed.city).toBe(cityDid);
    expect(parsed.holderDid).toBe(holderDid);
    expect(parsed.grantee).toBe(holderDid);
    expect(parsed.capCid).toBe(expectedCapCid);
    expect(parsed.key).toBe("grant-canonical-1");
    expect(parsed.allow).toEqual(["stt/start", "agent/*"]);
    expect(parsed.until).toBe(endMs);
    expect(passAllows(parsed, "stt", "start")).toBe(true);
    expect(passAllows(parsed, "stt", "get")).toBe(false);
    expect(passAllows(parsed, "agent", "start")).toBe(true);
    expect(passAllows(parsed, "host-agent", "start")).toBe(true);
    expect(passAllows(parsed, "svc", "call")).toBe(true);

    const legacy = parsePass(JSON.stringify({ type: "cap/grant", allow: ["notes.list"], until: 1_899_000_000 }));
    expect(legacy.allow).toEqual(["notes.list"]);
    expect(legacy.until).toBe(1_899_000_000_000);
  });

  test("parsePass validates standalone pol/assistant-credential and pol/daemon-broker bundles", async () => {
    const dir = makeTempDir("pol-pass-cred-");
    const giverSigner = secretKeySigner(randomSecretKey());
    const holderSecret = randomSecretKey();
    const holderDid = multikeyToDidKey(secretKeySigner(holderSecret).pub);
    const giverDid = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
    const cityDid = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
    const body: ValueMap = { who: holderDid, can: ["stt/start", "agent/*"], end: 1_900_000_000_000 };
    const header = await signRecord(
      { by: giverDid, to: cityDid, type: CAP_GRANT_TYPE, key: "k1", at: 1_750_000_000_000, body: bodyCid(body) },
      giverSigner,
    );
    const cap = recordCid(header).toString();

    const credPath = join(dir, "assistant.json");
    const credPayload = {
      $type: ASSISTANT_CREDENTIAL_TYPE,
      v: 1,
      cap,
      city: cityDid,
      giver: giverDid,
      key: "k1",
      who: holderDid,
      secret: base64urlEncode(holderSecret),
      can: ["stt/start", "agent/*"],
      end: 1_900_000_000_000,
    };
    writeFileSync(credPath, JSON.stringify(credPayload), { mode: 0o600 });

    const parsedCred = parsePass(credPath);
    expect(parsedCred.signed).toBe(true);
    expect(parsedCred.capCid).toBe(cap);
    expect(parsedCred.city).toBe(cityDid);
    expect(parsedCred.issuer).toBe(giverDid);
    expect(parsedCred.holderDid).toBe(holderDid);
    expect(parsedCred.holderSecret).toEqual(holderSecret);
    expect(parsedCred.allow).toEqual(["stt/start", "agent/*"]);
    expect(parsedCred.until).toBe(1_900_000_000_000);

    const wrongSecret = randomSecretKey();
    expect(() =>
      parsePass(
        JSON.stringify({
          ...credPayload,
          secret: base64urlEncode(wrongSecret),
        }),
      ),
    ).toThrow(/secret does not match who/i);

    const brokerDoc = {
      $type: DAEMON_BROKER_TYPE,
      v: 1,
      key: "brk-1",
      token: "broker-secret-token-value",
      dataDir: dir,
      socket: join(dir, "daemon.sock"),
      can: ["notes.list"],
      end: 1_900_000_000_000,
    };
    const parsedBroker = parsePass(JSON.stringify(brokerDoc));
    expect(parsedBroker.signed).toBe(false);
    expect(parsedBroker.key).toBe("brk-1");
    expect(parsedBroker.brokerToken).toBe("broker-secret-token-value");
    expect(parsedBroker.brokerSocket).toBe(join(dir, "daemon.sock"));
    expect(parsedBroker.brokerDataDir).toBe(dir);
    expect(parsedBroker.holderSecret).toBeUndefined();
    expect((await enforcePass(parsedBroker, "notes", "list", "read", { now: 1_800_000_000_000 })).ok).toBe(true);
    expect((await enforcePass(parsedBroker, "notes", "write", "write", { now: 1_800_000_000_000 })).ok).toBe(false);
  });

  test("daemon-brokers.json stores only SHA-256 hashes at 0o600 and rejects unknown, revoked, or expired tokens", async () => {
    const dir = makeTempDir("pol-broker-reg-");
    const cmds = createPassCommands({
      getDataDir: () => dir,
      getCity: () => "did:zu:q4cm5j2xk7hvn3oaz6t2wplb",
      now: () => 1_750_000_000_000,
    });
    const brokerOut = join(dir, "issued-broker.json");
    const grantRes = await cmds.grant?.run({
      can: ["notes.list", "bulletin.list"],
      mode: "broker",
      key: "b1",
      ttlSeconds: 60,
      out: brokerOut,
    });
    expect(grantRes?.ok).toBe(true);

    expect(lstatSync(brokerOut).mode & 0o777).toBe(0o600);
    const regPath = join(dir, DAEMON_BROKERS_FILE);
    expect(lstatSync(regPath).mode & 0o777).toBe(0o600);

    const parsedBrokerFile = JSON.parse(readFileSync(brokerOut, "utf8")) as { token: string; secret?: unknown };
    expect(typeof parsedBrokerFile.token).toBe("string");
    expect(parsedBrokerFile.secret).toBeUndefined();

    const rawRegistryText = readFileSync(regPath, "utf8");
    expect(rawRegistryText).not.toContain(parsedBrokerFile.token);
    expect(readDaemonBrokerGrants(dir)).toHaveLength(1);

    const valid = verifyDaemonBrokerToken(dir, parsedBrokerFile.token, 1_750_000_030_000);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.allow).toEqual(["notes.list", "bulletin.list"]);
      expect(valid.data.until).toBe(1_750_000_060_000);
    }

    const expired = verifyDaemonBrokerToken(dir, parsedBrokerFile.token, 1_750_000_060_000);
    expect(expired.ok).toBe(false);

    const unknown = verifyDaemonBrokerToken(dir, "unknown-token", 1_750_000_010_000);
    expect(unknown.ok).toBe(false);

    writeDaemonBrokerGrants(dir, []);
    const afterRevoke = verifyDaemonBrokerToken(dir, parsedBrokerFile.token, 1_750_000_010_000);
    expect(afterRevoke.ok).toBe(false);
    chmodSync(regPath, 0o600);
  });

  test("McpSessionTaint detects me/* args, private apps, and me/* output records, escalating only public writes", () => {
    expect(isPrivateMeRecordType("me")).toBe(true);
    expect(isPrivateMeRecordType("me/box")).toBe(true);
    expect(isPrivateMeRecordType("me/diary")).toBe(true);
    expect(isPrivateMeRecordType("memo/item")).toBe(false);
    expect(isPrivateMeRecordType("pol/note")).toBe(false);

    expect(extractPrivateScopeFromArgs("vault", "status", {})).toEqual(["vault.status"]);
    expect(extractPrivateScopeFromArgs("me", "read", {})).toEqual(["me.read"]);
    expect(extractPrivateScopeFromArgs("keys", "list", {})).toEqual(["keys.list"]);
    expect(extractPrivateScopeFromArgs("log", "query", { type: "me/diary" })).toEqual(["log.query(me/diary)"]);
    expect(extractPrivateScopeFromArgs("bulletin", "list", {})).toEqual([]);

    expect(
      extractPrivateScopeFromOutput("log", "query", {
        total: 1,
        records: [{ id: "cid1", type: "me/box", key: "slot-0" }],
      }),
    ).toEqual(["log.query(me/box)"]);
    expect(
      extractPrivateScopeFromOutput("log", "inspect", {
        id: "cid1",
        json: JSON.stringify({ header: { type: "me/secret", key: "k1" } }),
      }),
    ).toEqual(["log.inspect(me/secret)"]);

    const taint = new McpSessionTaint();
    expect(taint.isTainted()).toBe(false);
    expect(taint.requiresWriteEscalation("bulletin", "post", "write")).toBe(false);

    taint.recordAccess("bulletin", "list", {}, { notices: [{ type: "pol/notice", text: "public" }] });
    expect(taint.isTainted()).toBe(false);

    taint.recordAccess("log", "query", {}, { records: [{ type: "me/diary", key: "d1" }] });
    expect(taint.isTainted()).toBe(true);
    expect(taint.sources()).toEqual(["log.query(me/diary)"]);

    expect(taint.requiresWriteEscalation("bulletin", "post", "write")).toBe(true);
    expect(taint.requiresWriteEscalation("bulletin", "post", "write", { dryRun: true })).toBe(false);
    expect(taint.requiresWriteEscalation("bulletin", "list", "read")).toBe(false);
    expect(taint.requiresWriteEscalation("pass", "inspect", "read")).toBe(false);
    expect(taint.requiresWriteEscalation("vault", "rotateKey", "write")).toBe(false);
  });

  test("ScopedPass callers cannot bypass confirm: true with --yes or self-approve via pol resume, while owner resume succeeds", async () => {
    const dir = makeTempDir("pol-pass-confirm-");
    const cityDid = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
    app = await boot(profiles.cli, [localDeviceOverlay(dir, cityDid)], { modules: buildCliModules() });
    const runner = app.ctx.cliRunner;

    const createIo = captureCliIo(false);
    expect(await runner.runCommand(["identity", "create", "--name", "Owner", "--local", "--json"], createIo.io, { warm: true })).toBe(0);

    const widePass = JSON.stringify({ type: "cap/grant", can: ["vault/*", "pass/*"] });

    const ttyPassAttempt = captureCliIo(true);
    expect(
      await runner.runCommand(["vault", "rotateKey", "--yes", "--local", "--json", "--pass", widePass], ttyPassAttempt.io, { warm: true }),
    ).toBe(1);
    const halted = JSON.parse(ttyPassAttempt.out.join("\n")) as {
      ok: boolean;
      error: { code: string };
      approval?: { token: string };
    };
    expect(halted.ok).toBe(false);
    expect(halted.error.code).toBe("needs_approval");
    const approvalToken = halted.approval?.token ?? "";
    expect(approvalToken.length).toBeGreaterThan(10);

    const selfResumeIo = captureCliIo(false);
    expect(await runner.runResume([approvalToken, "--pass", widePass, "--json"], selfResumeIo.io, { warm: true })).toBe(1);
    const selfResumeJson = JSON.parse(selfResumeIo.out.join("\n")) as { ok: boolean; error: { code: string; messageKey: string } };
    expect(selfResumeJson.ok).toBe(false);
    expect(selfResumeJson.error.code).toBe("forbidden");
    expect(selfResumeJson.error.messageKey).toContain("Scoped passes cannot approve resume tokens");

    const ownerResumeIo = captureCliIo(false);
    expect(await runner.runResume([approvalToken, "--json"], ownerResumeIo.io, { warm: true })).toBe(0);
    const ownerResumeJson = JSON.parse(ownerResumeIo.out.join("\n")) as { ok: boolean; data: { currentKv: number } };
    expect(ownerResumeJson.ok).toBe(true);
    expect(ownerResumeJson.data.currentKv).toBeGreaterThanOrEqual(2);
  }, 20_000);
});
