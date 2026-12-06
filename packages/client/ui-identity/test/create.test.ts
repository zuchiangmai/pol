import { afterEach, expect, test, vi } from "vitest";
import { CARD_TYPE, type CreateEnv, createModel, isHandle, NAME_TYPE } from "../src/create.ts";
import type { Held } from "../src/keys.ts";
import type { MakeFailure } from "../src/model.ts";
import { personModel } from "../src/person.ts";

afterEach(() => vi.unstubAllGlobals());

const CITY = "did:zu:citycitycitycitycity";

interface Shape {
  readonly names?: Map<string, string>;
  readonly offline?: boolean;
  readonly held?: Held | undefined;
  readonly write?: (record: { key: string }) => Promise<void>;
  readonly raced?: boolean;
  readonly seat?: { readonly name: string; readonly key: string; readonly code: Uint8Array };
}

function device(shape: Shape = {}) {
  let held = shape.held;
  const names = shape.names ?? new Map<string, string>();
  const cards = new Map<string, string>();
  const written: { type: string; key: string; to: string; body: Record<string, unknown> }[] = [];
  const unlocked: string[] = [];
  const keys = {
    load: async () => held,
    save: async (next: Held) => {
      held = next;
    },
    forget: async () => {
      held = undefined;
    },
  };
  const person = personModel({
    ...keys,
    nickname: async (did) => cards.get(did) ?? null,
    name: async (did) => [...names].find(([, holder]) => holder === did)?.[0] ?? null,
    left: () => {},
  });
  const env: CreateEnv = {
    ...keys,
    person,
    garden: () => ({
      find: async (name) => {
        if (shape.offline) throw new TypeError("Failed to fetch");
        return names.get(name);
      },
      mine: async () => {
        if (shape.offline) throw new TypeError("Failed to fetch");
        return { name: [...names].find(([, did]) => did === held?.did)?.[0] ?? null };
      },
      forget: () => {},
    }),
    write: () => async (record) => {
      if (shape.offline) throw new TypeError("Failed to fetch");
      await shape.write?.(record);
      written.push(record);
      if (held && record.type === NAME_TYPE) names.set(record.key, shape.raced ? "did:zu:faster" : held.did);
      if (held && record.type === CARD_TYPE && typeof record.body.name === "string") cards.set(held.did, record.body.name);
    },
    unlock: (did) => void unlocked.push(did),
    ...(shape.seat ? { seat: () => shape.seat } : {}),
    city: CITY,
    config: { directory: "https://directory.test", dev: false, host: "https://city.test" },
    wait: async () => {},
  };
  return { model: createModel(env), person, held: () => held, written, unlocked, names };
}

const failure = async (p: Promise<unknown>): Promise<MakeFailure> => {
  try {
    await p;
  } catch (err) {
    return err as MakeFailure;
  }
  throw new Error("it was made");
};

test("a handle is 2 to 32 lower-case letters, digits and -; the city says whether it is free, or cannot be asked", async () => {
  expect(isHandle("lin")).toBe(true);
  expect(isHandle("a")).toBe(false);
  expect(isHandle("Lin")).toBe(false);
  expect(isHandle("-lin")).toBe(false);
  const { model } = device({ names: new Map([["taken", "did:zu:someone"]]) });
  expect(await model.check("A!")).toBe("bad");
  expect(await model.check("taken")).toBe("taken");
  expect(await model.check("lin")).toBe("free");
  expect(await device({ offline: true }).model.check("lin")).toBe("unknown");
});

test("a new identity: made, sent to the directory, kept here, unlocked, its name taken; then the recovery key is to be saved", async () => {
  const posted: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    posted.push(String(url));
    return new Response("", { status: 200 });
  });
  const { model, held, written, unlocked, person } = device();
  expect(await model.opening()).toBeUndefined();
  expect(await model.make("lin")).toBe("/new/key");
  const me = held();
  expect(me?.did).toMatch(/^did:zu:/);
  expect(me?.rotation).toBeDefined();
  expect(posted).toEqual([`https://directory.test/${me?.did}`]);
  expect(unlocked).toEqual([me?.did]);
  expect(written).toEqual([{ type: NAME_TYPE, key: "lin", to: CITY, body: {}, confirmed: true }]);
  expect(person.person.getSnapshot()).toMatchObject({ did: me?.did, name: "lin", recovery: "unsaved" });
  expect(await model.opening()).toBe("/new/key");
});

test("a reserved visa held here keeps its name: it is free to its holder, and its claim is signed before the name is taken", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
  const code = new Uint8Array(32).fill(4);
  const { model, written } = device({ names: new Map([["alice", "did:seat:bafyseat"]]), seat: { name: "alice", key: "bafyseat", code } });
  expect(await model.check("alice")).toBe("free");
  expect(await model.check("bob")).toBe("free");
  expect(await model.make("alice")).toBe("/new/key");
  expect(written.map((w) => [w.type, w.key])).toEqual([
    ["seat/claim", "bafyseat"],
    [NAME_TYPE, "alice"],
  ]);
  expect(written[0]?.body).toEqual({ code });
});

test("offline: the directory cannot be reached, so nothing is kept here, and nothing is half made", async () => {
  vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
  const { model, held, written } = device();
  expect(await failure(model.make("lin"))).toMatchObject({ made: false, word: undefined, why: "Failed to fetch" });
  expect(held()).toBeUndefined();
  expect(written).toEqual([]);
});

test("the city cannot be reached after the identity is made: the name is not taken, and coming back takes only the name", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
  const offline = device({ offline: true });
  expect(await failure(offline.model.make("lin"))).toMatchObject({ made: true, why: "Failed to fetch" });
  const made = offline.held();
  expect(made).toBeDefined();
  const back = device({ held: made });
  expect(await back.model.opening()).toBeUndefined();
  expect(await back.model.make("lin")).toBe("/new/key");
  expect(back.held()?.did).toBe(made?.did);
  expect(back.written.map((w) => w.key)).toEqual(["lin"]);
});

test("a name someone else took first is refused by the host, or found held by them while waiting: it is said as taken", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
  const refused = device({ write: async () => Promise.reject(Object.assign(new Error("taken"), { word: "deny" })) });
  expect(await failure(refused.model.make("lin"))).toMatchObject({ made: true, word: "deny" });
  const raced = device({ raced: true });
  const taken = await failure(raced.model.make("lin"));
  expect(taken).toMatchObject({ made: true, word: "deny" });
});

test("a new identity with a nickname writes both garden/name and site/card and separates nickname from handle", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
  const { model, held, written, person } = device();
  expect(await model.make("mochen", undefined, false, "  陈默  ")).toBe("/new/key");
  const me = held();
  expect(written).toEqual([
    { type: NAME_TYPE, key: "mochen", to: CITY, body: {}, confirmed: true },
    { type: CARD_TYPE, key: "card", to: CITY, body: { name: "陈默", bio: "", links: [] }, confirmed: true },
  ]);
  expect(me?.name).toBe("mochen");
  expect(me?.profiles?.[CITY]).toEqual({ name: "mochen" });
  expect(person.person.getSnapshot()).toMatchObject({ did: me?.did, nickname: "陈默", name: "mochen", recovery: "unsaved" });
});

test("when the directory stores genesis but the response drops, retrying make reuses the same candidate DID without minting orphans", async () => {
  const { operationCid } = await import("@pol/zu");
  type OpMap = Parameters<typeof operationCid>[0];
  const storedLogs = new Map<string, { did: string; operation: OpMap; cid: string; nullified: boolean; createdAt: string }[]>();
  let postCount = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      postCount += 1;
      const did = url.slice(url.lastIndexOf("/") + 1);
      const op = JSON.parse(String(init.body)) as OpMap;
      const existing = storedLogs.get(did) ?? [];
      if (existing.length > 0) return new Response("MisorderedOperationError", { status: 400 });
      storedLogs.set(did, [{ did, operation: op, cid: operationCid(op), nullified: false, createdAt: "2026-12-01T00:00:00.000Z" }]);
      if (postCount === 1) throw new TypeError("network timeout after directory commit");
      return new Response("", { status: 200 });
    }
    const match = /\/(did:zu:[a-z2-7]+)\/log\/audit$/.exec(url);
    if (match?.[1]) {
      const log = storedLogs.get(match[1]);
      return log ? new Response(JSON.stringify(log), { status: 200 }) : new Response("missing", { status: 404 });
    }
    return new Response("missing", { status: 404 });
  });

  const rig = device();
  expect(await failure(rig.model.make("vis01"))).toMatchObject({
    made: false,
    why: "network timeout after directory commit",
  });
  expect(rig.held()).toBeUndefined();
  expect(storedLogs.size).toBe(1);

  expect(await rig.model.make("vis01")).toBe("/new/key");
  expect(storedLogs.size).toBe(1);
  expect(rig.held()?.did).toBe([...storedLogs.keys()][0]);
  expect(rig.written.map((w) => w.key)).toEqual(["vis01"]);
});

test("prepareDraft pre-computes deterministic DID and recovery key locally and make reuses the exact same identity", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
  const { model, held, person } = device();
  const draft1 = await model.prepareDraft("ray");
  const draft2 = await model.prepareDraft("ray");
  expect(draft1).toEqual(draft2);
  expect(draft1.did.startsWith("did:zu:")).toBe(true);
  expect(draft1.recoveryKey.startsWith("p256:")).toBe(true);
  expect(held()).toBeUndefined();

  await model.make("ray");
  expect(held()?.did).toBe(draft1.did);
  expect(person.recoveryKey()).toBe(draft1.recoveryKey);
  expect(await person.confirm(draft1.recoveryKey)).toBe("saved");
  expect(person.person.getSnapshot()?.recovery).toBe("kept");
});
