import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorize,
  bodyCid,
  createGenesis,
  decode,
  encode,
  fromHex,
  type Header,
  operationCid,
  randomRotationSecret,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { endpoints } from "../src/index.ts";
import AuthService from "../src/plugins/auth.ts";
import BlobsService from "../src/plugins/blobs.ts";
import DidService from "../src/plugins/did.ts";
import HttpService from "../src/plugins/http.ts";
import RecordsService from "../src/plugins/records.ts";
import SvcService from "../src/plugins/registry.ts";
import SyncService from "../src/plugins/sync.ts";

class InMemoryHttpService extends HttpService {
  override async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    yield () => {};
  }
}

describe("Cordis host plugin endpoint parity", () => {
  let dataDir: string;
  let root: Context;
  const directoryRoutes = new Map<string, () => Response>();

  beforeEach(async () => {
    directoryRoutes.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const hit = directoryRoutes.get(String(input));
        return hit ? hit() : new Response("not found", { status: 404 });
      }),
    );
    dataDir = mkdtempSync(join(tmpdir(), "pol-host-plugins-"));
    root = new Context();
    await root.use(InMemoryHttpService, { port: 0, hostname: "127.0.0.1", origins: [] });
    await root.use(DidService, {
      data: dataDir,
      directory: "https://plc.test",
      dev: false,
      ttlMs: 60_000,
      maxStaleMs: 86_400_000,
      maxStaleAuthMs: 86_400_000,
      timeoutMs: 5_000,
    });
    await root.use(AuthService, {
      relayRooms: 64,
      relayBytes: 1_048_576,
      relayPerClient: 8,
    });
    await root.use(RecordsService, {
      data: dataDir,
      maxOpenStores: 64,
      newPeopleBurst: 64,
      newPeoplePerHour: 64,
    });
    await root.use(SyncService, {
      diffSetItems: 10_000,
      liveCarryBytes: 4096,
    });
    await root.use(BlobsService);
    await root.use(SvcService);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await root.fiber.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test("mounts every protocol endpoint from endpoints.ts on HttpService", () => {
    const expected = endpoints.map((e) => e.path).sort();
    expect(root.http.paths()).toEqual(expected);
  });

  test("serves OPTIONS and POST /.well-known/zu-pack with public and owner-gated me/box records", async () => {
    const aliceSigner = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
    const aliceRot = rotationKey("p256", randomRotationSecret("p256"));
    const aliceGen = await createGenesis({
      rotation: aliceRot,
      zuKeys: [aliceSigner.pub],
      services: {},
    });

    const auditLog = [
      {
        did: aliceGen.did,
        operation: aliceGen.op,
        cid: operationCid(aliceGen.op),
        nullified: false,
        createdAt: "2026-11-01T00:00:00.000Z",
      },
    ];
    directoryRoutes.set(`https://plc.test/${aliceGen.did}/log/audit`, () => Response.json(auditLog));
    directoryRoutes.set(`https://plc.test/${aliceGen.did}/log/last`, () => Response.json(aliceGen.op));

    const t0 = 1_794_528_000_000;
    const pubBody: ValueMap = { title: "Hello City" };
    const pubHeader = await signRecord({ by: aliceGen.did, type: "social/post", key: "p1", at: t0, body: bodyCid(pubBody) }, aliceSigner);
    const pubId = recordCid(pubHeader).toString();

    const boxBody: ValueMap = { v: 1, box: new Uint8Array([1, 2, 3, 4]) };
    const boxHeader = await signRecord(
      { by: aliceGen.did, type: "me/box", key: "slot-1", at: t0 + 1, body: bodyCid(boxBody) },
      aliceSigner,
    );
    const boxId = recordCid(boxHeader).toString();

    const delivered = await root.records.deliver(
      decode(
        encode({
          recs: [pubHeader, boxHeader],
          blocks: {
            [bodyCid(pubBody).toString()]: pubBody,
            [bodyCid(boxBody).toString()]: boxBody,
          },
        }),
      ),
    );
    expect(delivered).toEqual({ [pubId]: "ok", [boxId]: "ok" });

    const packUrl = "https://city.test/.well-known/zu-pack";
    const preflightRes = await root.http.answer(new Request(packUrl, { method: "OPTIONS" }));
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get("access-control-allow-origin")).toBe("*");

    const unauthRes = await root.http.answer(
      new Request(packUrl, {
        method: "POST",
        headers: { "content-type": "application/cbor" },
        body: encode({ cids: [pubId, boxId] }).slice(),
      }),
    );
    expect(unauthRes.status).toBe(200);
    const unauthPack = decode(new Uint8Array(await unauthRes.arrayBuffer())) as { recs: Header[]; blocks: ValueMap };
    expect(unauthPack.recs.map((h) => recordCid(h).toString())).toEqual([pubId]);

    const authHeader = await authorize(aliceGen.did, packUrl, aliceSigner);
    const authRes = await root.http.answer(
      new Request(packUrl, {
        method: "POST",
        headers: {
          "content-type": "application/cbor",
          authorization: authHeader,
        },
        body: encode({ cids: [pubId, boxId] }).slice(),
      }),
    );
    expect(authRes.status).toBe(200);
    const authPack = decode(new Uint8Array(await authRes.arrayBuffer())) as { recs: Header[]; blocks: ValueMap };
    expect(authPack.recs.map((h) => recordCid(h).toString())).toEqual([pubId, boxId]);
  });
});
