import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode, publicKeyOf, randomSecretKey, signBytes, toMultikey, type ValueMap } from "@pol/zu";
import { blindFinalize, blindStart } from "@pol/zu/blind";
import { afterEach, describe, expect, test } from "vitest";
import { fileBlindPassStore, liveProvider, memoryBlindPassStore } from "../src/live.ts";

const signBlindAction = (sk: Uint8Array, action: ValueMap): Uint8Array => signBytes(sk, encode(action));

const CITY = "did:zu:city11111111111111111111";
const ALICE = "did:zu:alice1111111111111111111";
const BOB = "did:zu:bob1111111111111111111111";
const STRANGER = "did:zu:stranger1111111111111111";
const EVENT_A = `${ALICE}~ev-a`;
const EVENT_B = `${ALICE}~ev-b`;

function makeHarness(opts: { closed?: boolean; liveEvents?: Set<string> } = {}) {
  const store = memoryBlindPassStore();
  const records = new Map<string, ValueMap>();
  let closed = opts.closed ?? false;
  const liveEvents = opts.liveEvents ?? new Set([EVENT_A, EVENT_B]);
  const residents = new Set([ALICE, BOB]);

  const provider = liveProvider({
    city: CITY,
    config: { sayPerMinute: 20, likePerMinute: 120, issuePerMinute: 300 },
    store,
    isResident: (asker) => asker !== undefined && residents.has(asker),
    isClosed: () => closed,
    isEventLive: (id) => liveEvents.has(id),
    readCityRecord: (type, key) => records.get(`${type}\0${key}`) as Record<string, unknown> | undefined,
    putCityRecord: async (type, key, body) => {
      records.set(`${type}\0${key}`, body);
      return "ok";
    },
  });

  const issuePass = async (resident: string, event: string) => {
    const aliasSk = randomSecretKey();
    const aliasPub = publicKeyOf(aliasSk);
    const { pk } = (await provider.call("key", {}, { to: CITY })) as { pk: Uint8Array };
    const req = blindStart(event, aliasPub, pk);
    const evalOut = (await provider.call("issue", { event, blinded: req.blinded }, { asker: resident, to: CITY })) as {
      evaluated: Uint8Array;
      proof: Uint8Array;
      pk: Uint8Array;
    };
    const token = blindFinalize(event, aliasPub, req, evalOut);
    return { aliasSk, aliasPub, token, req, pk };
  };

  return {
    provider,
    records,
    issuePass,
    setClosed: (v: boolean) => {
      closed = v;
    },
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("svc-live blind-signature service", () => {
  test("issues one blind pass per resident per event, allows idempotent retry, and rejects second distinct pass", async () => {
    const { provider, issuePass } = makeHarness();

    await expect(
      provider.call("issue", { event: EVENT_A, blinded: new Uint8Array(32) }, { asker: STRANGER, to: CITY }),
    ).rejects.toMatchObject({ word: "deny" });

    const pass = await issuePass(ALICE, EVENT_A);
    expect(pass.token).toHaveLength(64);

    const retry = (await provider.call("issue", { event: EVENT_A, blinded: pass.req.blinded }, { asker: ALICE, to: CITY })) as {
      evaluated: Uint8Array;
      proof: Uint8Array;
    };
    const retryToken = blindFinalize(EVENT_A, pass.aliasPub, pass.req, retry);
    expect(retryToken).toEqual(pass.token);

    const secondReq = blindStart(EVENT_A, publicKeyOf(randomSecretKey()), pass.pk);
    await expect(provider.call("issue", { event: EVENT_A, blinded: secondReq.blinded }, { asker: ALICE, to: CITY })).rejects.toMatchObject({
      word: "already",
    });

    const otherEvent = await issuePass(ALICE, EVENT_B);
    expect(otherEvent.token).toHaveLength(64);
  });

  test("relays anonymous say and like without caller authentication and rejects authenticated calls", async () => {
    const { provider, records, issuePass } = makeHarness();
    const alicePass = await issuePass(ALICE, EVENT_A);
    const bobPass = await issuePass(BOB, EVENT_A);

    const key = "anonkey00000001";
    const text = "What if we default to anonymous?";
    const saySig = signBlindAction(alicePass.aliasSk, { $type: "live/anon-say", event: EVENT_A, key, text });

    await expect(
      provider.call(
        "say",
        { event: EVENT_A, key, text, pub: alicePass.aliasPub, token: alicePass.token, sig: saySig },
        { asker: ALICE, to: CITY },
      ),
    ).rejects.toMatchObject({ word: "bad" });

    const posted = await provider.call(
      "say",
      { event: EVENT_A, key, text, pub: alicePass.aliasPub, token: alicePass.token, sig: saySig },
      { to: CITY },
    );
    expect(posted).toEqual({ ref: `${CITY}~${key}`, key });
    expect(records.get(`live/say\0${key}`)).toEqual({
      event: EVENT_A,
      text,
      anon: true,
      seat: toMultikey(alicePass.aliasPub),
    });

    const otherSig = signBlindAction(bobPass.aliasSk, { $type: "live/anon-say", event: EVENT_A, key, text: "hijack" });
    await expect(
      provider.call(
        "say",
        { event: EVENT_A, key, text: "hijack", pub: bobPass.aliasPub, token: bobPass.token, sig: otherSig },
        { to: CITY },
      ),
    ).rejects.toMatchObject({ word: "deny" });

    const thoughtRef = `${CITY}~${key}`;
    const likeSig1 = signBlindAction(bobPass.aliasSk, { $type: "live/anon-lean", event: EVENT_A, thought: thoughtRef, on: true, at: 100 });
    await expect(
      provider.call(
        "like",
        { event: EVENT_A, thought: thoughtRef, on: true, at: 100, pub: bobPass.aliasPub, token: bobPass.token, sig: likeSig1 },
        { to: CITY },
      ),
    ).resolves.toEqual({ ok: true });
    expect(records.get(`live/lean\0${thoughtRef}:${toMultikey(bobPass.aliasPub)}`)).toEqual({
      event: EVENT_A,
      thought: thoughtRef,
      seat: toMultikey(bobPass.aliasPub),
      at: 100,
    });

    const staleSig = signBlindAction(bobPass.aliasSk, { $type: "live/anon-lean", event: EVENT_A, thought: thoughtRef, on: false, at: 90 });
    await expect(
      provider.call(
        "like",
        { event: EVENT_A, thought: thoughtRef, on: false, at: 90, pub: bobPass.aliasPub, token: bobPass.token, sig: staleSig },
        { to: CITY },
      ),
    ).rejects.toMatchObject({ word: "stale" });

    const unlikeSig = signBlindAction(bobPass.aliasSk, {
      $type: "live/anon-lean",
      event: EVENT_A,
      thought: thoughtRef,
      on: false,
      at: 101,
    });
    await expect(
      provider.call(
        "like",
        { event: EVENT_A, thought: thoughtRef, on: false, at: 101, pub: bobPass.aliasPub, token: bobPass.token, sig: unlikeSig },
        { to: CITY },
      ),
    ).resolves.toEqual({ ok: true });
    expect(records.get(`live/lean\0${thoughtRef}:${toMultikey(bobPass.aliasPub)}`)).toEqual({
      event: EVENT_A,
      thought: thoughtRef,
      seat: toMultikey(bobPass.aliasPub),
      at: 101,
      off: true,
    });
  });

  test("an anonymous reply keeps the thought it answers, signed with the rest, and a bad ref or a tampered one is refused", async () => {
    const { provider, records, issuePass } = makeHarness();
    const pass = await issuePass(ALICE, EVENT_A);
    const key = "anonreply000001";
    const text = "I see it differently";
    const re = `${BOB}~first`;
    const sig = signBlindAction(pass.aliasSk, { $type: "live/anon-say", event: EVENT_A, key, text, re });
    const args = { event: EVENT_A, key, text, pub: pass.aliasPub, token: pass.token, sig };

    await expect(provider.call("say", { ...args, re: `${BOB}~other` }, { to: CITY })).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("say", args, { to: CITY })).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("say", { ...args, re: "no-ref" }, { to: CITY })).rejects.toMatchObject({ word: "bad" });

    await provider.call("say", { ...args, re }, { to: CITY });
    expect(records.get(`live/say\0${key}`)).toEqual({ event: EVENT_A, text, re, anon: true, seat: toMultikey(pass.aliasPub) });
  });

  test("rejects forged tokens, cross-event tokens, non-live events, and closed cities", async () => {
    const { provider, issuePass, setClosed } = makeHarness({ liveEvents: new Set([EVENT_A]) });
    const passA = await issuePass(ALICE, EVENT_A);

    const forged = new Uint8Array(64);
    const sig = signBlindAction(passA.aliasSk, { $type: "live/anon-say", event: EVENT_A, key: "k1", text: "hi" });
    await expect(
      provider.call("say", { event: EVENT_A, key: "k1", text: "hi", pub: passA.aliasPub, token: forged, sig }, { to: CITY }),
    ).rejects.toMatchObject({ word: "deny" });

    await expect(provider.call("issue", { event: EVENT_B, blinded: passA.req.blinded }, { asker: ALICE, to: CITY })).rejects.toMatchObject({
      word: "off",
    });

    setClosed(true);
    await expect(
      provider.call("say", { event: EVENT_A, key: "k1", text: "hi", pub: passA.aliasPub, token: passA.token, sig }, { to: CITY }),
    ).rejects.toMatchObject({ word: "closed" });
  });

  test("fileBlindPassStore persists keypair and issuance claims across restarts", () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-svc-live-"));
    tempDirs.push(dir);
    const file = join(dir, "live.json");

    const s1 = fileBlindPassStore(file);
    const kp1 = s1.keyPair();
    expect(s1.claim(EVENT_A, ALICE, "digest-1")).toBe("claimed");

    const s2 = fileBlindPassStore(file);
    const kp2 = s2.keyPair();
    expect(kp2.publicKey).toEqual(kp1.publicKey);
    expect(kp2.secretKey).toEqual(kp1.secretKey);
    expect(s2.claim(EVENT_A, ALICE, "digest-1")).toBe("same");
    expect(s2.claim(EVENT_A, ALICE, "digest-2")).toBe("conflict");
  });
});
