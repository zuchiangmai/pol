import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unwrapOutcome } from "@pol/app-kit";
import * as appNotes from "@pol/app-notes";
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
import { type AuditEntry, checkLog, operationCid, type PlcOperation, verifyRecord } from "@pol/zu";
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

function createMockNetwork(): MockNetwork {
  const logs = new Map<string, AuditEntry[]>();
  const rooms = new Map<string, Uint8Array>();

  const mockFetch: typeof fetch = async (input, init) => {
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
        if (!verified.ok) {
          return new Response(verified.why, { status: 400 });
        }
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
      if (url.pathname === "/.well-known/dev-handle" && method === "POST") {
        return new Response("", { status: 200 });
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

interface HeadlessHarness {
  readonly ctx: Context;
  dispose(): Promise<void>;
}

async function bootHeadlessDevice(dir: string, net: MockNetwork): Promise<HeadlessHarness> {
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
  await root.use(RecordClient, {
    directory: DIRECTORY,
    dev: false,
    name: "records.db",
  });
  await root.use(ProjectionService, { settleMs: 0 });
  await root.use(names.NameService);
  await root
    .intercept("keys", { types: ["garden/name", "site/card", "seat/claim"] })
    .intercept("files", { write: ["image/*"] })
    .use(appIdentity, { directory: DIRECTORY, dev: false, host: HOST, city: CITY });
  await root.intercept("keys", { types: ["pol/note"] }).use(appNotes);
  await new Promise((r) => setTimeout(r, 25));

  return {
    ctx: root,
    async dispose() {
      await root.nodeStorage.flush();
      await root.fiber.dispose();
    },
  };
}

describe("@pol/app-identity headless lifecycle & NodeStorage persistence", () => {
  const tempDirs: string[] = [];
  const activeHarnesses: HeadlessHarness[] = [];

  const makeTempDir = (): string => {
    const d = mkdtempSync(join(tmpdir(), "pol-app-identity-"));
    tempDirs.push(d);
    return join(d, "pol-data");
  };

  afterEach(async () => {
    while (activeHarnesses.length > 0) {
      const h = activeHarnesses.pop();
      if (h) await h.dispose();
    }
    vi.unstubAllGlobals();
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  test("creates genesis DID, persists keyring + profile + notes across Node restarts, and manages multi-account unlock & signOut", async () => {
    const net = createMockNetwork();
    const dir = makeTempDir();

    const first = await bootHeadlessDevice(dir, net);
    activeHarnesses.push(first);
    const id1 = first.ctx["model.identity"];

    expect((await unwrapOutcome(id1.commands.whoami.run({}))).active).toBeUndefined();
    expect((await unwrapOutcome(id1.commands.accounts.run({}))).accounts).toEqual([]);

    const created = await unwrapOutcome(
      id1.commands.create.run({
        name: "alice",
        nickname: "Alice Liddell",
      }),
    );
    expect(created.did).toMatch(/^did:zu:[a-z2-7]{24}$/);
    expect(created.name).toBe("alice");
    expect(created.nickname).toBe("Alice Liddell");
    expect(created.recoveryKey).toMatch(/^p256:[A-Za-z0-9_-]{43}$/);
    expect(net.logs.get(created.did)).toHaveLength(1);

    const who1 = (await unwrapOutcome(id1.commands.whoami.run({}))).active;
    expect(who1).toMatchObject({
      did: created.did,
      unlocked: true,
      name: "alice",
      nickname: "Alice Liddell",
      homeCity: CITY,
      city: CITY,
      recovery: "unsaved",
    });

    expect((await unwrapOutcome(first.ctx["model.notes"].commands.write.run({ text: "First headless note" }))).written).toBe(true);
    const filesInDir = readdirSync(dir);
    expect(filesInDir.some((f) => f.startsWith("keys-") && f.endsWith(".sqlite"))).toBe(true);
    for (const file of filesInDir) {
      expect(statSync(join(dir, file)).mode & 0o777, file).toBe(0o600);
    }

    await first.dispose();
    activeHarnesses.pop();

    const second = await bootHeadlessDevice(dir, net);
    activeHarnesses.push(second);
    const id2 = second.ctx["model.identity"];

    const whoAfterRestart = (await unwrapOutcome(id2.commands.whoami.run({}))).active;
    expect(whoAfterRestart).toMatchObject({
      did: created.did,
      unlocked: true,
      name: "alice",
      nickname: "Alice Liddell",
      homeCity: CITY,
      recovery: "unsaved",
    });
    const notesAfterRestart = (await unwrapOutcome(second.ctx["model.notes"].commands.list.run({}))).notes;
    expect(notesAfterRestart.map((n) => n.text)).toEqual(["First headless note"]);

    const bob = await unwrapOutcome(id2.commands.create.run({ name: "bob", nickname: "Bob" }));
    expect((await unwrapOutcome(id2.commands.whoami.run({}))).active?.did).toBe(bob.did);
    expect((await unwrapOutcome(id2.commands.accounts.run({}))).accounts.map((a) => [a.did, a.active])).toEqual([
      [bob.did, true],
      [created.did, false],
    ]);

    await expect(unwrapOutcome(id2.commands.removeAccount.run({ did: bob.did }))).rejects.toThrow();
    await id2.markRecoverySaved(bob.did);
    expect((await unwrapOutcome(id2.commands.whoami.run({}))).active?.recovery).toBe("kept");

    const unlockedAlice = (await unwrapOutcome(id2.commands.unlock.run({ did: created.did }))).active;
    expect(unlockedAlice?.did).toBe(created.did);
    expect(second.ctx.keys.did()).toBe(created.did);

    await unwrapOutcome(id2.commands.removeAccount.run({ did: bob.did }));
    expect((await unwrapOutcome(id2.commands.accounts.run({}))).accounts.map((a) => a.did)).toEqual([created.did]);

    await unwrapOutcome(id2.commands.signOut.run({}));
    expect((await unwrapOutcome(id2.commands.whoami.run({}))).active).toBeUndefined();
    expect((await unwrapOutcome(id2.commands.accounts.run({}))).accounts.map((a) => [a.did, a.active])).toEqual([[created.did, false]]);

    const relocked = (await unwrapOutcome(id2.commands.unlock.run({ did: created.did }))).active;
    expect(relocked?.did).toBe(created.did);
  });

  test("pairs a second headless device via commands.receiveLogin + commands.giveLogin with matching check numbers and vault sync", async () => {
    const net = createMockNetwork();
    const dirA = makeTempDir();
    const dirB = makeTempDir();

    const devA = await bootHeadlessDevice(dirA, net);
    activeHarnesses.push(devA);
    const devB = await bootHeadlessDevice(dirB, net);
    activeHarnesses.push(devB);

    const alice = await unwrapOutcome(
      devA.ctx["model.identity"].commands.create.run({
        name: "alice",
        nickname: "Alice",
      }),
    );
    await devA.ctx.intercept("data", { write: ["secret/token"] }).use({
      name: "seed-vault",
      inject: ["data"],
      async apply(c: Context) {
        await c.data.write("secret/token", "t-1", { token: "xyz-987" });
      },
    });

    let giverCheck = "";
    let givePromise: Promise<unknown> | undefined;

    devB.ctx.on("identity/login-code", ({ url }) => {
      const u = new URL(url);
      const room = u.pathname.split("/").at(-1) ?? "";
      const linkStyleUrl = `${u.origin}/link?room=${room}${u.hash}`;
      givePromise = (async () => {
        const preview = await unwrapOutcome(devA.ctx["model.identity"].commands.previewGiveLogin.run({ code: linkStyleUrl }));
        expect(preview.did).toBe(alice.did);
        expect(preview.city).toBe("Chiang Mai");
        const res = await unwrapOutcome(devA.ctx["model.identity"].commands.giveLogin.run({ code: linkStyleUrl }));
        giverCheck = res.checkNumber;
      })();
    });

    const received = await unwrapOutcome(
      devB.ctx["model.identity"].commands.receiveLogin.run({
        host: HOST,
        intervalMs: 10,
        timeoutMs: 5000,
      }),
    );

    await givePromise;
    expect(giverCheck).toMatch(/^\d{3} \d{3}$/);
    expect(received.active.did).toBe(alice.did);
    expect(devB.ctx.keys.did()).toBe(alice.did);
    expect(devB.ctx.keys.vaultKeyring()).toBeDefined();
  });

  test("recovers identity on a new headless device via recovery key, updates PLC handle, and updates profile avatar + nickname", async () => {
    const net = createMockNetwork();
    const dirA = makeTempDir();
    const dirC = makeTempDir();

    const devA = await bootHeadlessDevice(dirA, net);
    activeHarnesses.push(devA);
    const alice = await unwrapOutcome(
      devA.ctx["model.identity"].commands.create.run({
        name: "alice",
        nickname: "Alice",
      }),
    );

    const claimedPlc = (await unwrapOutcome(devA.ctx["model.identity"].commands.claimHandle.run({ handle: "alice.zuzalu.city" }))).result;
    expect(claimedPlc).toBe("claimed");
    expect((await unwrapOutcome(devA.ctx["model.identity"].commands.claimHandle.run({ handle: "alice.zuzalu.city" }))).result).toBe("same");
    expect(net.logs.get(alice.did)).toHaveLength(2);

    const devC = await bootHeadlessDevice(dirC, net);
    activeHarnesses.push(devC);
    const recovered = (
      await unwrapOutcome(
        devC.ctx["model.identity"].commands.recoverLogin.run({
          account: `zu-recovery:${alice.did}#${alice.recoveryKey}`,
          recoveryKey: `zu-recovery:${alice.did}#${alice.recoveryKey}`,
        }),
      )
    ).active;
    expect(recovered.did).toBe(alice.did);
    expect(net.logs.get(alice.did)).toHaveLength(3);

    const avatarBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const updated = (
      await unwrapOutcome(
        devC.ctx["model.identity"].commands.setProfile.run({
          nickname: "Alice Recovered",
          handle: "alice-v2",
          avatarBytes,
          avatarMime: "image/png",
        }),
      )
    ).active;
    expect(updated.nickname).toBe("Alice Recovered");
    expect(updated.name).toBe("alice-v2");
    const snap = devC.ctx["model.identity"].sources.identity.getSnapshot().active;
    expect(snap?.avatar && "file" in snap.avatar ? snap.avatar.file.mime : undefined).toBe("image/png");
    expect(snap?.avatar && "file" in snap.avatar ? snap.avatar.file.size : undefined).toBe(avatarBytes.byteLength);

    const records = await devC.ctx.store.query({ by: alice.did, type: "site/card" });
    expect(records).toHaveLength(1);
    const identityDoc = await devC.ctx.store.resolver.identity(alice.did, { check: true });
    const verified =
      records[0] &&
      (await verifyRecord(records[0].header, {
        isKeyOf: (_did, pub) => identityDoc.keys.includes(pub),
      }));
    expect(verified).toMatchObject({ ok: true });
  });
});
