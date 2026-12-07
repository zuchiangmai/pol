import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { Config, collectGrantDeliveries, createGrantRelay, fileDeliveredStore, GRANT_TYPE, postGrant } from "../src/index.ts";

const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const COORD = "did:zu:coordaaaaaaaaaaaaaaaaaaa";
const RESIDENT = "did:zu:residaaaaaaaaaaaaaaaaaaa";
const STRANGER = "did:zu:strangeraaaaaaaaaaaaaaaa";

let dir: string | undefined;
let httpServer: Server | undefined;

afterEach(async () => {
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer?.close(() => resolve()));
    httpServer = undefined;
  }
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

async function putSigned(
  storage: Storage,
  signerDid: string,
  signer: ReturnType<typeof secretKeySigner>,
  key: string,
  at: number,
  body: ValueMap | null,
  prev: ReturnType<typeof recordCid>[] = [],
) {
  const bCid = body === null ? null : bodyCid(body);
  const header = await signRecord(
    {
      by: signerDid,
      to: CITY,
      type: GRANT_TYPE,
      key,
      at,
      prev,
      body: bCid,
    },
    signer,
  );
  const cid = recordCid(header);
  const store = storage.person(signerDid);
  if (body !== null && bCid !== null) {
    store.putBody(bCid, encode(body));
  }
  store.put(cid, encode(header), header);
  return cid;
}

test("Config validates optional http(s) relay server URLs and service defaults", () => {
  const validate = (raw: unknown) => Config["~standard"].validate(raw);
  const defaults = Config({});
  expect({
    server: defaults.server,
    retryMs: defaults.retryMs.get(),
    timeoutMs: defaults.timeoutMs.get(),
    who: defaults.who.get(),
    sonioxBase: defaults.sonioxBase,
    asyncModel: defaults.asyncModel.get(),
    aiBase: defaults.aiBase,
    aiModel: defaults.aiModel.get(),
    microsPerSecond: defaults.microsPerSecond.get(),
    residentMonthlyMicros: defaults.residentMonthlyMicros.get(),
    asyncMicrosPerSecond: defaults.asyncMicrosPerSecond.get(),
    aiMicrosPerKChars: defaults.aiMicrosPerKChars.get(),
    titleMicros: defaults.titleMicros.get(),
    maxOpenLanes: defaults.maxOpenLanes.get(),
    maxAsyncRunning: defaults.maxAsyncRunning.get(),
    maxAsyncPerUser: defaults.maxAsyncPerUser.get(),
    maxAiRunning: defaults.maxAiRunning.get(),
    maxAiPerUser: defaults.maxAiPerUser.get(),
    pollMs: defaults.pollMs.get(),
  }).toEqual({
    server: "",
    retryMs: 60_000,
    timeoutMs: 15_000,
    who: "resident",
    sonioxBase: "https://api.soniox.com",
    asyncModel: "stt-async-v6",
    aiBase: "https://api.deepseek.com",
    aiModel: "deepseek-flash",
    microsPerSecond: 50,
    residentMonthlyMicros: 3_600_000,
    asyncMicrosPerSecond: 28,
    aiMicrosPerKChars: 250,
    titleMicros: 250,
    maxOpenLanes: 80,
    maxAsyncRunning: 20,
    maxAsyncPerUser: 5,
    maxAiRunning: 24,
    maxAiPerUser: 5,
    pollMs: 1_500,
  });
  expect("issues" in (validate({ maxAsyncPerUser: 0 }) as object)).toBe(true);
  expect("issues" in (validate({ maxAsyncPerUser: 33 }) as object)).toBe(true);
  expect("issues" in (validate({ maxAiPerUser: 0 }) as object)).toBe(true);
  expect("issues" in (validate({ maxAiPerUser: 33 }) as object)).toBe(true);
  expect("issues" in (validate({ aiMicrosPerKChars: -1 }) as object)).toBe(true);
  expect("issues" in (validate({ titleMicros: 10_001 }) as object)).toBe(true);
  expect("issues" in (validate({ maxAsyncRunning: 500, maxAiRunning: 500, maxOpenLanes: 500 }) as object)).toBe(false);
  const trimmed = Config({ server: "https://talk.example.org///" });
  expect([trimmed.server, trimmed.retryMs.get(), trimmed.timeoutMs.get()]).toEqual(["https://talk.example.org", 60_000, 15_000]);
  expect("issues" in (validate({ server: "ftp://talk.example.org" }) as object)).toBe(true);
  expect("issues" in (validate({ server: "not-a-url" }) as object)).toBe(true);
});

test("collects coordinator grants, replacements, and tombstones while ignoring non-coordinators", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-svc-zutalk-"));
  const storage = new Storage(dir);
  try {
    const coordKey = secretKeySigner(randomSecretKey());
    const strangerKey = secretKeySigner(randomSecretKey());
    const now = Date.UTC(2026, 10, 27, 12, 0);

    const g1 = await putSigned(storage, COORD, coordKey, "k1", now - 30_000, {
      to: RESIDENT,
      cents: 500,
      until: now + 86_400_000,
    });
    const g1Next = await putSigned(
      storage,
      COORD,
      coordKey,
      "k1",
      now - 20_000,
      {
        to: RESIDENT,
        cents: 1500,
        until: now + 2 * 86_400_000,
      },
      [g1],
    );

    const g2 = await putSigned(storage, COORD, coordKey, "k2", now - 15_000, {
      to: RESIDENT,
      cents: 1000,
      until: now + 86_400_000,
    });
    const g2Gone = await putSigned(storage, COORD, coordKey, "k2", now - 5_000, null, [g2]);

    await putSigned(storage, STRANGER, strangerKey, "forged", now - 1_000, {
      to: RESIDENT,
      cents: 9999,
      until: now + 86_400_000,
    });

    const deliveries = collectGrantDeliveries(storage, CITY, (by) => by === COORD, [COORD]);
    expect(deliveries.map((d) => [d.key, d.cid, d.payload.body !== undefined])).toEqual([
      ["k1", g1Next.toString(), true],
      ["k2", g2Gone.toString(), false],
    ]);
    expect(deliveries[0]?.payload.body).toEqual({
      to: RESIDENT,
      cents: 1500,
      until: now + 2 * 86_400_000,
    });
    const removedHeader = deliveries[1]?.payload.record as { body?: unknown } | undefined;
    expect(removedHeader?.body).toBeNull();
  } finally {
    storage.close();
  }
});

test("relays grants over HTTP to /grants, retries 502 responses, persists 0600 state across restarts, and disposes cleanly", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-svc-zutalk-http-"));
  const storage = new Storage(dir);
  try {
    const coordKey = secretKeySigner(randomSecretKey());
    const now = Date.UTC(2026, 10, 27, 12, 0);
    const cid = await putSigned(storage, COORD, coordKey, "http-1", now, {
      to: RESIDENT,
      cents: 2000,
      until: now + 86_400_000,
    });

    const received: unknown[] = [];
    let failFirst = true;
    httpServer = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/grants") {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (failFirst) {
          failFirst = false;
          res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: "upstream" }));
          return;
        }
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ cid: cid.toString() }));
      });
    });

    const port = await new Promise<number>((resolve) => {
      httpServer?.listen(0, "127.0.0.1", () => {
        const addr = httpServer?.address();
        resolve(typeof addr === "object" && addr !== null ? addr.port : 0);
      });
    });
    const serverUrl = `http://127.0.0.1:${port}`;
    const stateDir = join(dir, "zutalk");
    const store = fileDeliveredStore(stateDir, CITY);

    const relay = createGrantRelay({
      collect: () => collectGrantDeliveries(storage, CITY, (by) => by === COORD, [COORD]),
      store,
      send: (d) => postGrant(serverUrl, 5_000, d),
      retryMs: 40,
    });

    const stop = relay.start();
    const stateFile = join(stateDir, `${encodeURIComponent(CITY)}.json`);
    const deadline = Date.now() + 3_000;
    while ((received.length < 1 || !existsSync(stateFile)) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    stop();

    expect(received).toHaveLength(1);
    expect(statSync(stateFile).mode & 0o777).toBe(0o600);

    const secondRelay = createGrantRelay({
      collect: () => collectGrantDeliveries(storage, CITY, (by) => by === COORD, [COORD]),
      store: fileDeliveredStore(stateDir, CITY),
      send: (d) => postGrant(serverUrl, 5_000, d),
      retryMs: 1_000,
    });
    expect(await secondRelay.flush()).toBe(0);
    expect(received).toHaveLength(1);
  } finally {
    storage.close();
  }
});
