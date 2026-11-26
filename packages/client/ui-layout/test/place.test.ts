// Local-first foreign-city resolution (`shownCity`): a city already kept on this device with a known host returns
// immediately without waiting on slow or dead networks, while background directory resolution updates storage and
// notifies `onMoved` only when the city genuinely migrated to a new host.

import type { KeptCity } from "@pol/contract/places";
import { didOfGenesis, operationCid, randomRotationSecret, rotationKey, signOperation } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { type ShownCity, shownCity } from "../src/place.ts";

const OWN = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const KEY = "pol.places:test";

function memStorage(initial: readonly KeptCity[] = []): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  if (initial.length > 0) data.set(KEY, JSON.stringify(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

async function makeForeignCity(host: string) {
  const rot = rotationKey("p256", randomRotationSecret("p256"));
  const op = await signOperation(
    {
      type: "plc_operation",
      rotationKeys: [rot.didKey],
      verificationMethods: {},
      alsoKnownAs: [],
      services: { pol: { type: "city", endpoint: host } },
      prev: null,
    },
    rot,
  );
  const did = didOfGenesis(op);
  const audit = [{ did, operation: op, cid: operationCid(op), nullified: false, createdAt: "2026-11-26T00:00:00.000Z" }];
  return { did, audit };
}

test("kept foreign city opens immediately in 0 ms on a blackholed network (by DID and by handle)", async () => {
  const { did } = await makeForeignCity("https://shan.example");
  const storage = memStorage([
    {
      did,
      host: "https://shan.example",
      handle: "shan.example",
      name: "山城",
      about: "云上山城",
      since: 1_700_000_000_000,
    },
  ]);

  // Network hangs forever (simulating weak Wi-Fi / captive portal before 4 s timeout).
  const hangingFetch: typeof fetch = () => new Promise<Response>(() => {});

  const startDid = performance.now();
  const byDid = await shownCity(`/${did}/plaza`, OWN, {
    directory: "https://plc.zuzalu.ink",
    dev: false,
    storage,
    placesKey: KEY,
    fetch: hangingFetch,
    timeoutMs: 4000,
  });
  const elapsedDid = performance.now() - startDid;

  expect(elapsedDid).toBeLessThan(100);
  expect(byDid).toEqual({
    did,
    host: "https://shan.example",
    handle: "shan.example",
    name: "山城",
    about: "云上山城",
    prefix: `/${did}`,
  });

  const startHandle = performance.now();
  const byHandle = await shownCity("/shan.example/events", OWN, {
    directory: "https://plc.zuzalu.ink",
    dev: false,
    storage,
    placesKey: KEY,
    fetch: hangingFetch,
    timeoutMs: 4000,
  });
  const elapsedHandle = performance.now() - startHandle;

  expect(elapsedHandle).toBeLessThan(100);
  expect(byHandle).toEqual({
    did,
    host: "https://shan.example",
    handle: "shan.example",
    name: "山城",
    about: "云上山城",
    prefix: "/shan.example",
  });
});

test("kept foreign city refreshes in background and invokes onMoved after updating storage when host changes", async () => {
  const { did, audit } = await makeForeignCity("https://new-shan.example");
  const storage = memStorage([
    {
      did,
      host: "https://old-shan.example",
      name: "旧山城",
      since: 1_700_000_000_000,
    },
  ]);

  let releaseDirectory: (() => void) | undefined;
  const gate = new Promise<void>((r) => {
    releaseDirectory = r;
  });

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith(`/${did}/log/audit`)) {
      await gate;
      return Response.json(audit);
    }
    if (url === "https://new-shan.example/.well-known/pol-city") {
      return Response.json({ did, name: "新山城", about: "已迁址" });
    }
    return new Response("not found", { status: 404 });
  };

  const moved: ShownCity[] = [];
  const immediate = await shownCity(`/${did}/plaza`, OWN, {
    directory: "https://plc.zuzalu.ink",
    dev: false,
    storage,
    placesKey: KEY,
    fetch: mockFetch,
    onMoved: (fresh) => moved.push(fresh),
  });

  // Boot receives the kept host immediately before the directory answers.
  expect(immediate?.host).toBe("https://old-shan.example");
  expect(moved).toEqual([]);

  releaseDirectory?.();
  await vi.waitFor(() => expect(moved).toHaveLength(1));
  expect(moved[0]).toEqual({
    did,
    host: "https://new-shan.example",
    name: "新山城",
    about: "已迁址",
    prefix: `/${did}`,
  });

  // Storage was updated before `onMoved`, so a subsequent boot uses the new host immediately without looping.
  const stored = JSON.parse(storage.data.get(KEY) ?? "[]") as KeptCity[];
  expect(stored[0]?.host).toBe("https://new-shan.example");
  expect(stored[0]?.name).toBe("新山城");
});

test("unkept foreign city falls back cleanly when offline and resolves from directory when online", async () => {
  const { did, audit } = await makeForeignCity("https://sea.example");
  const offlineFetch: typeof fetch = async () => {
    throw new TypeError("Failed to fetch");
  };

  const offline = await shownCity(`/${did}/plaza`, OWN, {
    directory: "https://plc.zuzalu.ink",
    dev: false,
    storage: memStorage(),
    placesKey: KEY,
    fetch: offlineFetch,
    timeoutMs: 50,
  });
  expect(offline).toBeUndefined();

  const onlineFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith(`/${did}/log/audit`)) {
      return Response.json(audit);
    }
    if (url === "https://sea.example/.well-known/pol-city") {
      return Response.json({ did, name: "海城" });
    }
    return new Response("not found", { status: 404 });
  };

  const online = await shownCity(`/${did}/plaza`, OWN, {
    directory: "https://plc.zuzalu.ink",
    dev: false,
    storage: memStorage(),
    placesKey: KEY,
    fetch: onlineFetch,
  });
  expect(online).toEqual({
    did,
    host: "https://sea.example",
    name: "海城",
    prefix: `/${did}`,
  });
});
