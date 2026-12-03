import { keyMessage, newLoginCode, randomSecretKey, readKeyMessage, readLoginCode, sealKey } from "@pol/zu";
import { expect, test } from "vitest";
import { CODE_MS, type GiveEnv, giver, normalizeLoginCode, postSealedWithRetry, receiver } from "../src/link.ts";
import { checkNumber, epkOf, spaced } from "../src/link-check.ts";

const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

test("both sides work out the same six digits; another sealer's key gives other digits", async () => {
  const code = await newLoginCode("https://city.test");
  const msg = keyMessage("did:zu:x", randomSecretKey());
  const a = await sealKey(code.url, msg);
  const b = await sealKey(code.url, msg);
  const epkA = epkOf(a.sealed) as Uint8Array;
  const giverNumber = checkNumber(readLoginCode(code.url).publicKey, epkA);
  expect(giverNumber).toMatch(/^\d{6}$/);
  expect(checkNumber(code.publicKey, epkA)).toBe(giverNumber);
  expect(checkNumber(code.publicKey, epkOf(b.sealed) as Uint8Array)).not.toBe(giverNumber);
  expect(spaced("012345")).toBe("012 345");
  expect(epkOf(new Uint8Array([1, 2, 3]))).toBeUndefined();
});

function relay() {
  const rooms = new Map<string, Uint8Array>();
  return {
    rooms,
    wait: async (roomUrl: string) => {
      for (let i = 0; i < 200; i++) {
        const got = rooms.get(roomUrl);
        if (got) return got;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return undefined;
    },
  };
}

const holding = (did: string, secret: Uint8Array, over: Partial<GiveEnv> = {}): GiveEnv => ({
  held: async () => ({ did, secret }),
  post: async () => {},
  name: async () => "试用居民",
  cityOf: async (origin) => (origin === "https://city.test" ? "zutest" : undefined),
  ...over,
});

test("a phone's camera opens /link: it asks before anything is handed over, both show one number, the key is taken on 一致", async () => {
  const secret = randomSecretKey();
  const did = `did:zu:${"a".repeat(24)}`;
  const { rooms, wait } = relay();
  const accepted: Uint8Array[] = [];
  const NOW = Date.UTC(2026, 10, 18);

  const receiving = receiver({
    newCode: () => newLoginCode("https://city.test"),
    wait,
    accept: async (bytes) => {
      accepted.push(new Uint8Array(bytes));
      return true;
    },
    current: async () => "did:zu:someoneelse",
    now: () => NOW,
  });
  const stop = receiving.start();
  await flush();
  const shown = receiving.receiving.getSnapshot();
  if (shown.step !== "code") throw new Error(`no code: ${shown.step}`);
  expect(shown.until - NOW).toBe(CODE_MS);
  expect(shown.url).toMatch(/^https:\/\/city\.test\/\.well-known\/zu-relay\/[0-9a-f]{32}#/);

  const giving = giver(holding(did, secret, { post: async (roomUrl, sealed) => void rooms.set(roomUrl, new Uint8Array(sealed)) }));
  const left = giving.start(shown.url);
  await flush();
  expect(giving.giving.getSnapshot()).toEqual({ step: "confirm", name: "试用居民", city: "zutest", site: "city.test", sending: false });
  expect(rooms.size).toBe(0);
  await giving.allow();
  const sent = giving.giving.getSnapshot();
  if (sent.step !== "sent") throw new Error(`not sent: ${sent.step}`);
  expect(sent.number).toMatch(/^\d{3} \d{3}$/);

  await flush(60);
  const compare = receiving.receiving.getSnapshot();
  expect(compare).toEqual({ step: "compare", number: sent.number, did, replaces: true, taking: false, refused: false });
  expect(accepted).toEqual([]);
  expect(await receiving.yes()).toBe(true);
  expect(accepted).toHaveLength(1);
  expect(readKeyMessage(accepted[0] as Uint8Array)?.key).toEqual(secret);
  left();
  stop();
});

test("不一致 takes nothing; a key that does not check out against the directory is refused, and the page says so", async () => {
  const secret = randomSecretKey();
  const { rooms, wait } = relay();
  let checks = true;
  const receiving = receiver({
    newCode: () => newLoginCode("https://city.test"),
    wait,
    accept: async () => checks,
    current: async () => undefined,
  });
  const take = async () => {
    receiving.start();
    await flush();
    const at = receiving.receiving.getSnapshot();
    if (at.step !== "code") throw new Error("no code");
    const giving = giver(holding("did:zu:x", secret, { post: async (roomUrl, sealed) => void rooms.set(roomUrl, new Uint8Array(sealed)) }));
    giving.start(at.url);
    await flush();
    await giving.allow();
    await flush(60);
  };
  await take();
  expect(receiving.receiving.getSnapshot()).toMatchObject({ step: "compare", replaces: false });
  receiving.no();
  expect(receiving.receiving.getSnapshot()).toEqual({ step: "cancelled" });
  expect(await receiving.yes()).toBe(false);

  checks = false;
  await take();
  expect(await receiving.yes()).toBe(false);
  expect(receiving.receiving.getSnapshot()).toMatchObject({ step: "compare", taking: true, refused: true });
});

test("the viewfinder refuses what is not a code, and 取消 hands nothing over", async () => {
  const posted: string[] = [];
  const giving = giver(
    holding("did:zu:x", randomSecretKey(), {
      name: async () => undefined,
      cityOf: async () => undefined,
      post: async (roomUrl) => void posted.push(roomUrl),
    }),
  );
  giving.start();
  expect(giving.giving.getSnapshot()).toEqual({ step: "scan" });
  expect(giving.take("https://city.test/somewhere")).toBe(false);
  expect(giving.take((await newLoginCode("https://city.test")).url)).toBe(true);
  await flush();
  expect(giving.giving.getSnapshot()).toEqual({ step: "confirm", name: undefined, city: undefined, site: "city.test", sending: false });
  giving.cancel();
  await giving.allow();
  expect(posted).toEqual([]);
});

test("a code used already, and a relay that fails, say so after 允许", async () => {
  const code = (await newLoginCode("https://city.test")).url;
  const used = giver(holding("did:zu:x", randomSecretKey(), { post: async () => Promise.reject(new Error("this code was used already")) }));
  used.start(code);
  await flush();
  await used.allow();
  expect(used.giving.getSnapshot()).toEqual({ step: "used" });
  const failed = giver(holding("did:zu:x", randomSecretKey(), { post: async () => Promise.reject(new Error("the relay answered 500")) }));
  failed.start(code);
  await flush();
  await failed.allow();
  expect(failed.giving.getSnapshot()).toEqual({ step: "failed", why: "the relay answered 500", answered: true });

  let attempts = 0;
  const recoverable = giver(
    holding("did:zu:x", randomSecretKey(), {
      post: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("the relay answered 429");
      },
    }),
  );
  recoverable.start(code);
  await flush();
  await recoverable.allow();
  expect(recoverable.giving.getSnapshot()).toEqual({ step: "failed", why: "the relay answered 429", answered: true });
  await recoverable.allow();
  expect(attempts).toBe(2);
  expect(recoverable.giving.getSnapshot().step).toBe("sent");
});

test("take opens confirm immediately without blocking on slow network name or city lookups, then backfills", async () => {
  const code = (await newLoginCode("https://city.test")).url;
  let resolveName: ((v: string | undefined) => void) | undefined;
  let resolveCity: ((v: string | undefined) => void) | undefined;
  const posted: string[] = [];

  const giving = giver(
    holding("did:zu:x", randomSecretKey(), {
      cachedName: () => "本地昵称",
      name: () =>
        new Promise((r) => {
          resolveName = r;
        }),
      cityOf: () =>
        new Promise((r) => {
          resolveCity = r;
        }),
      post: async (roomUrl) => void posted.push(roomUrl),
    }),
  );

  giving.start();
  expect(giving.take(code)).toBe(true);
  expect(giving.giving.getSnapshot().step).toBe("reading");
  await flush();
  expect(giving.giving.getSnapshot()).toEqual({
    step: "confirm",
    name: "本地昵称",
    city: undefined,
    site: "city.test",
    sending: false,
  });

  resolveName?.("远端花园名");
  resolveCity?.("清迈城");
  await flush();
  expect(giving.giving.getSnapshot()).toEqual({
    step: "confirm",
    name: "远端花园名",
    city: "清迈城",
    site: "city.test",
    sending: false,
  });

  await giving.allow();
  expect(posted).toHaveLength(1);
  expect(giving.giving.getSnapshot().step).toBe("sent");
});

test("postSealedWithRetry retries 429, 503, and transient network failures, and fails fast on 409", async () => {
  const waits: number[] = [];
  let calls = 0;
  await postSealedWithRetry("https://city.test/.well-known/zu-relay/00112233445566778899aabbccddeeff", new Uint8Array([9, 8, 7]), {
    sleep: async (ms) => void waits.push(ms),
    fetch: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      if (calls === 2) return new Response("rate limited", { status: 429, headers: { "retry-after": "2" } });
      if (calls === 3) return new Response("busy", { status: 503 });
      return new Response(null, { status: 204 });
    },
  });
  expect(calls).toBe(4);
  expect(waits).toEqual([600, 2000, 2800]);

  let conflictCalls = 0;
  await expect(
    postSealedWithRetry("https://city.test/.well-known/zu-relay/00112233445566778899aabbccddeeff", new Uint8Array([1]), {
      sleep: async () => {},
      fetch: async () => {
        conflictCalls += 1;
        return new Response("used", { status: 409 });
      },
    }),
  ).rejects.toThrow("this code was used already");
  expect(conflictCalls).toBe(1);
});

test("/link on a browser without the identity says where it is; a link cut short says so", async () => {
  const code = (await newLoginCode("https://city.test")).url;
  const none = giver(holding("did:zu:x", randomSecretKey(), { held: async () => undefined }));
  none.start(code);
  await flush();
  expect(none.giving.getSnapshot()).toEqual({ step: "none" });
  none.start("https://city.test/.well-known/zu-relay/abc");
  expect(none.giving.getSnapshot()).toEqual({ step: "cut" });
});

test("a code nobody reads in time expires, and a new one can be made; leaving stops the wait", async () => {
  let waits = 0;
  const receiving = receiver({
    newCode: () => newLoginCode("https://city.test"),
    wait: async () => {
      waits++;
      return undefined;
    },
    accept: async () => true,
    current: async () => undefined,
  });
  const stop = receiving.start();
  await flush();
  expect(receiving.receiving.getSnapshot()).toEqual({ step: "expired" });
  receiving.again();
  await flush();
  expect(waits).toBe(2);
  expect(receiving.receiving.getSnapshot()).toEqual({ step: "expired" });

  let signal: AbortSignal | undefined;
  const leaving = receiver({
    newCode: () => newLoginCode("https://city.test"),
    wait: (_room, s) => {
      signal = s;
      return new Promise(() => {});
    },
    accept: async () => true,
    current: async () => undefined,
  });
  const leave = leaving.start();
  await flush();
  expect(signal?.aborted).toBe(false);
  leave();
  stop();
  expect(signal?.aborted).toBe(true);
});

test("redirected /link?room=…#<pk> URLs normalize to relay codes, and transient directory errors allow retrying 一致", async () => {
  const code = await newLoginCode("https://city.test");
  const parsed = new URL(code.url);
  const room = parsed.pathname.split("/").pop() ?? "";
  const redirected = `https://city.test/link?room=${room}${parsed.hash}`;
  expect(normalizeLoginCode(redirected)).toBe(code.url);
  expect(normalizeLoginCode("https://city.test/link?room=bad")).toBeUndefined();

  const { rooms, wait } = relay();
  let attempts = 0;
  const receiving = receiver({
    newCode: async () => code,
    wait,
    accept: async () => {
      attempts++;
      if (attempts === 1) throw new Error("PLC timeout");
      return true;
    },
    current: async () => undefined,
  });
  receiving.start();
  await flush();
  const giving = giver(
    holding("did:zu:x", randomSecretKey(), { post: async (roomUrl, sealed) => void rooms.set(roomUrl, new Uint8Array(sealed)) }),
  );
  expect(giving.take(redirected)).toBe(true);
  await flush();
  await giving.allow();
  await flush(60);

  expect(await receiving.yes()).toBe(false);
  expect(receiving.said.getSnapshot()).toBe("PLC timeout");
  expect(receiving.receiving.getSnapshot()).toMatchObject({ step: "compare", taking: false, refused: false });
  expect(await receiving.yes()).toBe(true);
});
