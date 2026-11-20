// 新建身份's model (create.ts): a handle the city says is free, then the
// identity and its name. While the city or the directory cannot be reached,
// nothing is made: no identity without its name, no keys kept for an identity
// the directory never heard of. A device left part-way with an identity and no
// name only takes the name. The directory and the city stand in here; the
// keys are held in memory. Made-up keys only.

import { afterEach, expect, test, vi } from "vitest";
import { type CreateEnv, createModel, isHandle, NAME_TYPE } from "../src/create.ts";
import type { Held } from "../src/keys.ts";
import type { MakeFailure } from "../src/model.ts";
import { personModel } from "../src/person.ts";

afterEach(() => vi.unstubAllGlobals());

const CITY = "did:zu:citycitycitycitycity";

interface Shape {
  /** Who holds each name; a throw when the city cannot be asked. */
  readonly names?: Map<string, string>;
  readonly offline?: boolean;
  readonly held?: Held | undefined;
  /** What the host says of a name written. */
  readonly write?: (record: { key: string }) => Promise<void>;
  /** Someone else's name for the city once the name is written: it took the name first. */
  readonly raced?: boolean;
}

function device(shape: Shape = {}) {
  let held = shape.held;
  const names = shape.names ?? new Map<string, string>();
  const written: { type: string; key: string; to: string }[] = [];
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
      if (held) names.set(record.key, shape.raced ? "did:zu:faster" : held.did);
    },
    unlock: (did) => void unlocked.push(did),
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
  // Back at /new with the name taken: there is nothing to make, the recovery key is next.
  expect(await model.opening()).toBe("/new/key");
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
  // The same device, the city back: the identity it holds takes the name; no second identity is made.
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
