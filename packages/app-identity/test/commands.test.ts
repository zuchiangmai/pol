import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import {
  CityService,
  ConfirmService,
  DataService,
  FileService,
  KeyService,
  LinkService,
  ProjectionService,
  RecordClient,
} from "@pol/device";
import { NodeStorageService } from "@pol/device/node-storage";
import * as locale from "@pol/locale";
import * as names from "@pol/names";
import { type AuditEntry, checkLog, newLoginCode, operationCid, type PlcOperation } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as appIdentity from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const HOST = "http://city.localhost";
const DIRECTORY = "http://plc.localhost";

interface MockNetwork {
  readonly fetch: typeof fetch;
  readonly logs: Map<string, AuditEntry[]>;
  readonly rooms: Map<string, Uint8Array>;
}

function createMockNetwork(offline = false): MockNetwork {
  const logs = new Map<string, AuditEntry[]>();
  const rooms = new Map<string, Uint8Array>();

  const mockFetch: typeof fetch = async (input, init) => {
    if (offline) return new Promise<Response>(() => {});
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

    if (url.origin === DIRECTORY) {
      const auditMatch = /^\/(did:[^/]+)\/log\/audit$/.exec(url.pathname);
      if (auditMatch && method === "GET") {
        const did = decodeURIComponent(auditMatch[1] ?? "");
        const entries = logs.get(did);
        if (!entries) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(entries), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const submitMatch = /^\/(did:[^/]+)$/.exec(url.pathname);
      if (submitMatch && method === "GET") {
        const did = decodeURIComponent(submitMatch[1] ?? "");
        const entries = logs.get(did);
        const latest = entries?.filter((e) => !e.nullified).at(-1)?.operation as PlcOperation | undefined;
        if (!latest) return new Response("not found", { status: 404 });
        const doc = {
          id: did,
          alsoKnownAs: latest.alsoKnownAs,
          verificationMethod: Object.entries(latest.verificationMethods).map(([frag, dk]) => ({
            id: `${did}#${frag}`,
            type: "Multikey",
            controller: did,
            publicKeyMultibase: dk.replace(/^did:key:/, ""),
          })),
          service: Object.entries(latest.services).map(([id, s]) => ({
            id: `#${id}`,
            type: s.type,
            serviceEndpoint: s.endpoint,
          })),
        };
        return new Response(JSON.stringify(doc), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (submitMatch && method === "POST") {
        const did = decodeURIComponent(submitMatch[1] ?? "");
        const rawText = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as ArrayBuffer);
        const op = JSON.parse(rawText) as PlcOperation;
        const prev = logs.get(did) ?? [];
        const nextEntry: AuditEntry = {
          did,
          operation: op,
          cid: operationCid(op),
          nullified: false,
          createdAt: new Date().toISOString(),
        };
        const candidate = [...prev, nextEntry];
        const verified = checkLog(did, candidate);
        if (!verified.ok) return new Response(verified.why, { status: 400 });
        logs.set(did, candidate);
        return new Response("", { status: 200 });
      }
    }

    if (url.origin === HOST) {
      if (url.pathname === "/.well-known/pol-city" && method === "GET") {
        return new Response(JSON.stringify({ did: CITY, name: "Chiang Mai" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const relayMatch = /^\/\.well-known\/zu-relay\/([0-9a-f]{32})$/.exec(url.pathname);
      if (relayMatch) {
        const room = relayMatch[1] ?? "";
        if (method === "POST") {
          if (rooms.has(room)) return new Response("used", { status: 409 });
          const body = init?.body;
          let bytes = new Uint8Array(0);
          if (ArrayBuffer.isView(body)) {
            bytes = new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
          } else if (body instanceof ArrayBuffer) {
            bytes = new Uint8Array(body.slice(0));
          } else if (typeof body === "string") {
            bytes = new TextEncoder().encode(body);
          }
          rooms.set(room, bytes);
          return new Response("", { status: 200 });
        }
        if (method === "GET") {
          const payload = rooms.get(room);
          if (!payload) return new Response("", { status: 404 });
          return new Response(new Uint8Array(payload), {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          });
        }
      }
    }

    return new Response("not found", { status: 404 });
  };

  return { fetch: mockFetch, logs, rooms };
}

interface Harness {
  readonly ctx: Context;
  dispose(): Promise<void>;
}

async function bootDevice(dir: string, net: MockNetwork): Promise<Harness> {
  vi.stubGlobal("fetch", net.fetch);
  const root = new Context();
  root.on("link/fetch", (req) => net.fetch(req));
  await root.use(NodeStorageService, { dir });
  await root.use(locale);
  await root.use(KeyService, { sensitive: [] });
  await root.use(ConfirmService, { policy: "approve" });
  await root.use(LinkService, { origin: HOST });
  await root.use(CityService, { city: CITY, label: "Chiang Mai" });
  await root.use(DataService, { space: "personal", name: "data.db", attachToPod: false });
  await root.use(FileService, { name: "files.db" });
  await root.use(RecordClient, { directory: DIRECTORY, dev: false, name: "records.db" });
  await root.use(ProjectionService, { settleMs: 0 });
  await root.use(names.NameService);
  await root
    .intercept("keys", { types: ["garden/name", "site/card", "seat/claim"] })
    .intercept("files", { write: ["image/*"] })
    .use(appIdentity, { directory: DIRECTORY, dev: false, host: HOST, city: CITY });
  return {
    ctx: root,
    async dispose() {
      await root.nodeStorage.flush();
      await root.fiber.dispose();
    },
  };
}

describe("@pol/app-identity commands", () => {
  const tempDirs: string[] = [];
  const harnesses: Harness[] = [];

  const makeDir = (): string => {
    const d = mkdtempSync(join(tmpdir(), "pol-id-cmds-"));
    tempDirs.push(d);
    return join(d, "data");
  };

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.dispose();
    }
    vi.unstubAllGlobals();
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  test("passes checkCommandSchemas and checkCommandsOffline with a hung host", async () => {
    const net = createMockNetwork(true);
    const h = await bootDevice(makeDir(), net);
    harnesses.push(h);
    const cmds = h.ctx["model.identity"].commands;

    expect(Object.keys(cmds).sort()).toEqual([
      "accounts",
      "claimHandle",
      "create",
      "giveLogin",
      "previewGiveLogin",
      "receiveLogin",
      "recoverLogin",
      "removeAccount",
      "setProfile",
      "signOut",
      "unlock",
      "whoami",
    ]);
    expect(cmds.removeAccount.confirm).toBe(true);
    expect(cmds.giveLogin.confirm).toBe(true);
    expect(checkCommandSchemas("identity", cmds)).toEqual([]);
    expect(await checkCommandsOffline("identity", cmds)).toEqual([]);
  });

  test("executes create, whoami, accounts, claimHandle, setProfile, signOut, unlock, removeAccount, previewGiveLogin, giveLogin, and recoverLogin", async () => {
    const net = createMockNetwork(false);
    const devA = await bootDevice(makeDir(), net);
    harnesses.push(devA);
    const cmdsA = devA.ctx["model.identity"].commands;

    expect(await cmdsA.whoami.run({})).toEqual({ ok: true, data: {} });
    expect(await cmdsA.accounts.run({})).toEqual({ ok: true, data: { accounts: [] } });

    const badCreate = await cmdsA.create.run({ name: "INVALID NAME!" });
    expect(badCreate.ok).toBe(false);
    if (!badCreate.ok) expect(badCreate.error.nextStep).toBeTruthy();

    const created = await cmdsA.create.run({ name: "alice", nickname: "Alice" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.data.did).toMatch(/^did:zu:/);
    expect(created.data.name).toBe("alice");
    expect(created.data.nickname).toBe("Alice");

    const who = await cmdsA.whoami.run({});
    expect(who.ok).toBe(true);
    if (who.ok) expect(who.data.active?.did).toBe(created.data.did);

    const claimed = await cmdsA.claimHandle.run({ handle: "alice.zuzalu.city" });
    expect(claimed).toEqual({ ok: true, data: { result: "claimed" } });

    const badProfile = await cmdsA.setProfile.run({ avatarBytes: new Uint8Array([1, 2, 3]) });
    expect(badProfile.ok).toBe(false);
    if (!badProfile.ok) {
      expect(badProfile.error.code).toBe("invalid");
      expect(badProfile.error.field).toBe("avatarMime");
      expect(badProfile.error.nextStep).toBeTruthy();
    }

    const updated = await cmdsA.setProfile.run({
      nickname: "Alice Updated",
      avatarBytes: new Uint8Array([137, 80, 78, 71]),
      avatarMime: "image/png",
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.data.active.nickname).toBe("Alice Updated");

    const loginCode = await newLoginCode(HOST);
    const preview = await cmdsA.previewGiveLogin.run({ code: loginCode.url });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.data.did).toBe(created.data.did);
      expect(preview.data.checkNumber).toMatch(/^\d{3} \d{3}$/);
    }

    const badPreview = await cmdsA.previewGiveLogin.run({ code: "not-a-code" });
    expect(badPreview.ok).toBe(false);
    if (!badPreview.ok) {
      expect(badPreview.error.code).toBe("invalid");
      expect(badPreview.error.nextStep).toBeTruthy();
    }

    const given = await cmdsA.giveLogin.run({ code: loginCode.url });
    expect(given.ok).toBe(true);
    if (given.ok) expect(given.data.did).toBe(created.data.did);

    const devB = await bootDevice(makeDir(), net);
    harnesses.push(devB);
    const cmdsB = devB.ctx["model.identity"].commands;

    const badRecover = await cmdsB.recoverLogin.run({ account: created.data.did, recoveryKey: "bad-key" });
    expect(badRecover.ok).toBe(false);
    if (!badRecover.ok) {
      expect(badRecover.error.code).toBe("invalid");
      expect(badRecover.error.nextStep).toBeTruthy();
    }

    const recovered = await cmdsB.recoverLogin.run({
      account: created.data.did,
      recoveryKey: created.data.recoveryKey,
    });
    expect(recovered.ok).toBe(true);
    if (recovered.ok) expect(recovered.data.active.did).toBe(created.data.did);

    expect(await cmdsA.signOut.run({})).toEqual({ ok: true, data: { signedOut: true } });
    expect(await cmdsA.whoami.run({})).toEqual({ ok: true, data: {} });

    const missingUnlock = await cmdsA.unlock.run({ did: "did:zu:missingaccount1234567890" });
    expect(missingUnlock.ok).toBe(false);
    if (!missingUnlock.ok) {
      expect(missingUnlock.error.code).toBe("not_found");
      expect(missingUnlock.error.nextStep).toBeTruthy();
    }

    const unlocked = await cmdsA.unlock.run({ did: created.data.did });
    expect(unlocked.ok).toBe(true);
    if (unlocked.ok) expect(unlocked.data.active?.did).toBe(created.data.did);

    const refusedRemove = await cmdsA.removeAccount.run({ did: created.data.did });
    expect(refusedRemove.ok).toBe(false);
    if (!refusedRemove.ok) {
      expect(refusedRemove.error.code).toBe("conflict");
      expect(refusedRemove.error.nextStep).toBeTruthy();
    }

    const forcedRemove = await cmdsA.removeAccount.run({ did: created.data.did, force: true });
    expect(forcedRemove).toEqual({ ok: true, data: { removed: true, did: created.data.did } });
    expect(await cmdsA.accounts.run({})).toEqual({ ok: true, data: { accounts: [] } });
  });
});
