import {
  createVaultKeyring,
  encodeVaultKeyring,
  type Identity,
  keyMessage,
  loginRequest,
  publicKeyOf,
  READY,
  randomSecretKey,
  readKeyMessage,
  readLoginRequest,
  toMultikey,
} from "@pol/zu";
import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import type { AccountItem } from "../src/model.ts";
import {
  type ExportedHeld,
  type IncomingMessage,
  isAllowedLoginOrigin,
  type OpenerTarget,
  type PopupWindow,
  parseSameTarget,
  sameGiver,
  sameReceiver,
  verifyCityAt,
} from "../src/same.ts";

const OWN_HOST = "https://city-b.test";
const CITY_A_ORIGIN = "https://city-a.test";
const CITY_A_DID = "did:zu:cityacityacityacityacity";
const CITY_B_DID = "did:zu:citybcitybcitybcitybcity";
const ALICE_DID = "did:zu:bc57kuynij5us2z5llvflxqm";
const BOB_DID = "did:zu:otherotherotherotherot23";

function makeMessageBus() {
  const handlers = new Set<(event: IncomingMessage) => void>();
  return {
    listen(handler: (event: IncomingMessage) => void) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit(event: IncomingMessage) {
      for (const h of [...handlers]) h(event);
    },
    count: () => handlers.size,
  };
}

function cityIdentity(did: string, endpoint: string): Identity {
  return {
    did,
    keys: [],
    handles: [],
    services: { pol: { type: "city", endpoint } },
  };
}

function personIdentity(did: string, secret: Uint8Array, handles: string[] = []): Identity {
  return {
    did,
    keys: [toMultikey(publicKeyOf(secret))],
    handles,
    services: {},
  };
}

describe("origin and PLC bidirectional city verification", () => {
  test("isAllowedLoginOrigin permits HTTPS everywhere and localhost HTTP only when dev is true", () => {
    expect(isAllowedLoginOrigin("https://zuchiangmai.com", false)).toBe(true);
    expect(isAllowedLoginOrigin("http://zuchiangmai.com", false)).toBe(false);
    expect(isAllowedLoginOrigin("http://localhost:4102", false)).toBe(false);
    expect(isAllowedLoginOrigin("http://localhost:4102", true)).toBe(true);
    expect(isAllowedLoginOrigin("http://127.0.0.1:4102", true)).toBe(true);
    expect(isAllowedLoginOrigin("http://alice.localhost:4102", true)).toBe(true);
    expect(isAllowedLoginOrigin("http://evil.com", true)).toBe(false);
    expect(isAllowedLoginOrigin("null", true)).toBe(false);
    expect(isAllowedLoginOrigin("https://zuchiangmai.com/extra", false)).toBe(false);
  });

  test("parseSameTarget normalizes bare domains, handles, HTTPS URLs, and dev localhost URLs", () => {
    expect(parseSameTarget("zuchiangmai.com", false)).toEqual({
      origin: "https://zuchiangmai.com",
      host: "zuchiangmai.com",
      hadScheme: false,
    });
    expect(parseSameTarget(" @Alice.ZuChiangMai.com ", false)).toEqual({
      origin: "https://alice.zuchiangmai.com",
      host: "alice.zuchiangmai.com",
      hadScheme: false,
    });
    expect(parseSameTarget("https://polis.exe.xyz/login", false)).toEqual({
      origin: "https://polis.exe.xyz",
      host: "polis.exe.xyz",
      hadScheme: true,
    });
    expect(parseSameTarget("http://polis.exe.xyz", false)).toBeUndefined();
    expect(parseSameTarget("localhost:4102", false)).toBeUndefined();
    expect(parseSameTarget("localhost:4102", true)).toEqual({
      origin: "http://localhost:4102",
      host: "localhost:4102",
      hadScheme: false,
    });
  });

  test("property: verifyCityAt accepts iff pol-city DID resolves to a city service matching exact origin", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("https://city-a.test", "https://evil.test", "http://evil.test", "http://127.0.0.1:4102"),
        fc.boolean(),
        fc.constantFrom("valid-city", "stolen-city-did", "person-did", "missing-pol-city", "plc-down"),
        async (origin, dev, scenario) => {
          const fakeFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (!url.endsWith("/.well-known/pol-city")) return new Response("not found", { status: 404 });
            if (scenario === "missing-pol-city") return new Response("no", { status: 404 });
            if (scenario === "person-did") {
              return new Response(JSON.stringify({ did: ALICE_DID, name: "伪城" }), { status: 200 });
            }
            const claimedDid = CITY_A_DID;
            return new Response(JSON.stringify({ did: claimedDid, name: "清迈城" }), { status: 200 });
          };
          const resolveIdentity = async (did: string): Promise<Identity> => {
            if (scenario === "plc-down") throw new TypeError("Failed to fetch");
            if (did === ALICE_DID) return personIdentity(ALICE_DID, new Uint8Array(32).fill(1));
            const plcEndpoint = scenario === "stolen-city-did" ? "https://zuchiangmai.com" : origin;
            return cityIdentity(did, plcEndpoint);
          };

          const res = await verifyCityAt(origin, { dev, fetch: fakeFetch, resolveIdentity });
          const allowedScheme = origin.startsWith("https://") || (dev && origin === "http://127.0.0.1:4102");
          const shouldPass = allowedScheme && scenario === "valid-city";
          expect(res.ok).toBe(shouldPass);
          if (res.ok) {
            expect(res.city.did).toBe(CITY_A_DID);
            expect(res.city.origin).toBe(origin);
            expect(res.city.name).toBe("清迈城");
          } else if (allowedScheme && scenario === "plc-down") {
            expect(res.why).toBe("unreachable");
          } else {
            expect(res.why).toBe("unverified");
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("sameGiver (/login giving side)", () => {
  const aliceSecret = randomSecretKey();
  const bobSecret = randomSecretKey();
  const vaultBytes = encodeVaultKeyring(createVaultKeyring(new Uint8Array(32).fill(5)));
  const aliceItem: AccountItem = {
    did: ALICE_DID,
    name: "Alice",
    handle: "alice.city-b.test",
    recovery: "kept",
    current: true,
  };
  const bobItem: AccountItem = {
    did: BOB_DID,
    name: "Bob",
    handle: null,
    recovery: "elsewhere",
    current: false,
  };
  const exportedByDid: Record<string, ExportedHeld> = {
    [ALICE_DID]: { did: ALICE_DID, secret: aliceSecret, homeCity: CITY_B_DID, vault: vaultBytes },
    [BOB_DID]: { did: BOB_DID, secret: bobSecret, homeCity: CITY_B_DID, vault: vaultBytes },
  };

  test("refuses immediately when framed inside an iframe without posting READY or listening", async () => {
    const bus = makeMessageBus();
    const sent: { message: unknown; targetOrigin: string }[] = [];
    const opener: OpenerTarget = { postMessage: (message, targetOrigin) => void sent.push({ message, targetOrigin }) };
    const close = vi.fn();
    const giver = sameGiver({
      dev: false,
      ownHost: OWN_HOST,
      isFramed: () => true,
      opener: () => opener,
      close,
      listen: bus.listen,
      accounts: async () => ({ activeDid: ALICE_DID, items: [aliceItem] }),
      exportHeld: async (did) => exportedByDid[did],
      resolveIdentity: async () => cityIdentity(CITY_A_DID, CITY_A_ORIGIN),
    });
    const stop = giver.start();
    expect(giver.asked.getSnapshot()).toEqual({ step: "refused", origin: "", why: "framed" });
    expect(sent).toEqual([]);
    expect(bus.count()).toBe(0);
    await giver.give();
    expect(sent).toEqual([]);
    giver.refuse();
    expect(close).toHaveBeenCalledTimes(1);
    stop();
  });

  test("blocks phishing site claiming another city's DID and blocks same-origin requests", async () => {
    const bus = makeMessageBus();
    const sent: { message: unknown; targetOrigin: string }[] = [];
    const opener: OpenerTarget = { postMessage: (message, targetOrigin) => void sent.push({ message, targetOrigin }) };
    const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({ did: CITY_A_DID, name: "假清迈城" }), { status: 200 });
    const giver = sameGiver({
      dev: false,
      ownHost: OWN_HOST,
      isFramed: () => false,
      opener: () => opener,
      close: () => {},
      listen: bus.listen,
      fetch: fakeFetch,
      accounts: async () => ({ activeDid: ALICE_DID, items: [aliceItem] }),
      exportHeld: async (did) => exportedByDid[did],
      resolveIdentity: async () => cityIdentity(CITY_A_DID, "https://zuchiangmai.com"),
    });
    const stop = giver.start();
    await vi.waitFor(() => expect(sent).toEqual([{ message: READY, targetOrigin: "*" }]));
    bus.emit({ data: loginRequest(), origin: "https://evil-phish.test", source: opener });
    await vi.waitFor(() =>
      expect(giver.asked.getSnapshot()).toEqual({
        step: "refused",
        origin: "https://evil-phish.test",
        why: "unverified",
      }),
    );
    await giver.give();
    expect(sent).toHaveLength(1);
    stop();

    const sameBus = makeMessageBus();
    const sameG = sameGiver({
      dev: false,
      ownHost: OWN_HOST,
      isFramed: () => false,
      opener: () => opener,
      close: () => {},
      listen: sameBus.listen,
      fetch: fakeFetch,
      accounts: async () => ({ activeDid: ALICE_DID, items: [aliceItem] }),
      exportHeld: async (did) => exportedByDid[did],
      resolveIdentity: async () => cityIdentity(CITY_B_DID, OWN_HOST),
    });
    const stopSame = sameG.start();
    await vi.waitFor(() => expect(sameG.asked.getSnapshot().step).toBe("waiting"));
    sameBus.emit({ data: loginRequest(), origin: OWN_HOST, source: opener });
    await vi.waitFor(() =>
      expect(sameG.asked.getSnapshot()).toEqual({
        step: "refused",
        origin: OWN_HOST,
        why: "same-origin",
      }),
    );
    stopSame();
  });

  test("locks onto the first LoginRequest origin (blocking TOCTOU swap) and hands over full identity + homeCity + VaultKeyring", async () => {
    const bus = makeMessageBus();
    const sent: { message: unknown; targetOrigin: string }[] = [];
    const opener: OpenerTarget = { postMessage: (message, targetOrigin) => void sent.push({ message, targetOrigin }) };
    const close = vi.fn();
    const fakeFetch: typeof fetch = async (input) => {
      if (String(input) === `${CITY_A_ORIGIN}/.well-known/pol-city`) {
        return new Response(JSON.stringify({ did: CITY_A_DID, name: "第二城" }), { status: 200 });
      }
      return new Response("no", { status: 404 });
    };
    const giver = sameGiver({
      dev: false,
      ownHost: OWN_HOST,
      isFramed: () => false,
      opener: () => opener,
      close,
      listen: bus.listen,
      fetch: fakeFetch,
      accounts: async () => ({ activeDid: ALICE_DID, items: [aliceItem, bobItem] }),
      exportHeld: async (did) => exportedByDid[did],
      resolveIdentity: async () => cityIdentity(CITY_A_DID, CITY_A_ORIGIN),
    });
    const stop = giver.start();
    await vi.waitFor(() => expect(giver.asked.getSnapshot().step).toBe("waiting"));

    bus.emit({ data: loginRequest(), origin: CITY_A_ORIGIN, source: opener });
    expect(bus.count()).toBe(0);
    bus.emit({ data: loginRequest(), origin: "https://evil.test", source: opener });

    await vi.waitFor(() => expect(giver.asked.getSnapshot().step).toBe("asked"));
    const snap = giver.asked.getSnapshot();
    expect(snap).toMatchObject({
      step: "asked",
      city: { did: CITY_A_DID, origin: CITY_A_ORIGIN, site: "city-a.test", name: "第二城" },
      selectedDid: ALICE_DID,
      signedOut: false,
    });

    await giver.give();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.targetOrigin).toBe(CITY_A_ORIGIN);
    const received = readKeyMessage(sent[1]?.message as Uint8Array);
    expect(received?.did).toBe(ALICE_DID);
    expect(received?.key).toEqual(aliceSecret);
    expect(received?.home).toBe(CITY_B_DID);
    expect(received?.vault).toEqual(vaultBytes);
    expect(close).toHaveBeenCalledTimes(1);
    stop();
  });

  test("does NOT auto-select saved accounts when signed out: requires explicit account selection before give()", async () => {
    const bus = makeMessageBus();
    const sent: { message: unknown; targetOrigin: string }[] = [];
    const opener: OpenerTarget = { postMessage: (message, targetOrigin) => void sent.push({ message, targetOrigin }) };
    const close = vi.fn();
    const giver = sameGiver({
      dev: false,
      ownHost: OWN_HOST,
      isFramed: () => false,
      opener: () => opener,
      close,
      listen: bus.listen,
      fetch: async () => new Response(JSON.stringify({ did: CITY_A_DID, name: "第二城" }), { status: 200 }),
      accounts: async () => ({ activeDid: undefined, items: [{ ...aliceItem, current: false }, bobItem] }),
      exportHeld: async (did) => exportedByDid[did],
      resolveIdentity: async () => cityIdentity(CITY_A_DID, CITY_A_ORIGIN),
    });
    const stop = giver.start();
    await vi.waitFor(() => expect(giver.asked.getSnapshot().step).toBe("waiting"));
    bus.emit({ data: loginRequest(), origin: CITY_A_ORIGIN, source: opener });
    await vi.waitFor(() => expect(giver.asked.getSnapshot().step).toBe("asked"));
    expect(giver.asked.getSnapshot()).toMatchObject({
      step: "asked",
      selectedDid: undefined,
      signedOut: true,
    });

    await giver.give();
    expect(sent).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();

    giver.select(BOB_DID);
    expect(giver.asked.getSnapshot()).toMatchObject({ step: "asked", selectedDid: BOB_DID });
    await giver.give();
    expect(sent).toHaveLength(2);
    expect(readKeyMessage(sent[1]?.message as Uint8Array)?.did).toBe(BOB_DID);
    expect(close).toHaveBeenCalledTimes(1);
    stop();
  });

  test("dead host / hung PLC directory times out cleanly to refused(unreachable) and cleans up on dispose", async () => {
    const bus = makeMessageBus();
    const opener: OpenerTarget = { postMessage: () => {} };
    const giver = sameGiver({
      dev: false,
      ownHost: OWN_HOST,
      isFramed: () => false,
      opener: () => opener,
      close: () => {},
      listen: bus.listen,
      timeoutMs: 40,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
        }),
      accounts: async () => ({ activeDid: ALICE_DID, items: [aliceItem] }),
      exportHeld: async (did) => exportedByDid[did],
      resolveIdentity: async () => cityIdentity(CITY_A_DID, CITY_A_ORIGIN),
    });
    const stop = giver.start();
    await vi.waitFor(() => expect(giver.asked.getSnapshot().step).toBe("waiting"));
    bus.emit({ data: loginRequest(), origin: CITY_A_ORIGIN, source: opener });
    await vi.waitFor(() =>
      expect(giver.asked.getSnapshot()).toEqual({
        step: "refused",
        origin: CITY_A_ORIGIN,
        why: "unreachable",
      }),
    );
    stop();
  });
});

describe("sameReceiver (/receive/city receiving side)", () => {
  const aliceSecret = randomSecretKey();
  const vaultBytes = encodeVaultKeyring(createVaultKeyring(new Uint8Array(32).fill(3)));

  test("resolves personal handle to parent city's zu-login, verifies PLC city, opens popup synchronously, and accepts full KeyMessage", async () => {
    const bus = makeMessageBus();
    const popupSent: { message: unknown; targetOrigin: string }[] = [];
    let popupClosed = false;
    const popup: PopupWindow = {
      get closed() {
        return popupClosed;
      },
      postMessage: (message, targetOrigin) => void popupSent.push({ message, targetOrigin }),
    };
    const openedUrls: string[] = [];
    const accepted: { did: string; home: string | undefined; vault: Uint8Array | undefined }[] = [];

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://alice.city-b.test/.well-known/zu-login") return new Response("not here", { status: 404 });
      if (url === `${OWN_HOST}/.well-known/zu-login`) return new Response(`${OWN_HOST}/login`, { status: 200 });
      if (url === `${OWN_HOST}/.well-known/pol-city`) {
        return new Response(JSON.stringify({ did: CITY_B_DID, name: "清迈城" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const rec = sameReceiver({
      dev: false,
      ownHost: CITY_A_ORIGIN,
      listen: bus.listen,
      fetch: fakeFetch,
      openWindow: (url) => {
        openedUrls.push(url);
        return popup;
      },
      resolveIdentity: async (did) => {
        if (did === CITY_B_DID) return cityIdentity(CITY_B_DID, OWN_HOST);
        if (did === ALICE_DID) return personIdentity(ALICE_DID, aliceSecret, ["alice.city-b.test"]);
        throw new Error("unknown");
      },
      resolveHandleDid: async (handle) => (handle === "alice.city-b.test" ? ALICE_DID : undefined),
      accept: async (bytes, expectedDid) => {
        const msg = readKeyMessage(bytes, expectedDid);
        if (!msg) return undefined;
        accepted.push({ did: msg.did, home: msg.home, vault: msg.vault });
        return msg.did;
      },
      pollMs: 25,
    });

    const stop = rec.start();
    await rec.find("alice.city-b.test");
    expect(rec.said.getSnapshot()).toBe("");
    expect(rec.state.getSnapshot()).toEqual({
      step: "ready",
      city: { did: CITY_B_DID, origin: OWN_HOST, site: "city-b.test", name: "清迈城" },
      loginUrl: `${OWN_HOST}/login`,
      expectedDid: ALICE_DID,
      accountLabel: "alice.city-b.test",
    });

    rec.open();
    expect(openedUrls).toEqual([`${OWN_HOST}/login`]);
    expect(rec.state.getSnapshot().step).toBe("waiting");

    bus.emit({ data: READY, origin: "https://evil.test", source: popup });
    expect(popupSent).toEqual([]);

    bus.emit({ data: READY, origin: OWN_HOST, source: popup });
    expect(popupSent).toHaveLength(1);
    expect(popupSent[0]?.targetOrigin).toBe(OWN_HOST);
    expect(readLoginRequest(popupSent[0]?.message as Uint8Array)).toEqual({
      $type: "login",
      v: 1,
      did: ALICE_DID,
    });

    bus.emit({
      data: keyMessage(ALICE_DID, aliceSecret, CITY_B_DID, vaultBytes),
      origin: OWN_HOST,
      source: popup,
    });
    popupClosed = true;

    await vi.waitFor(() =>
      expect(rec.state.getSnapshot()).toEqual({
        step: "done",
        did: ALICE_DID,
        city: { did: CITY_B_DID, origin: OWN_HOST, site: "city-b.test", name: "清迈城" },
      }),
    );
    expect(accepted).toEqual([{ did: ALICE_DID, home: CITY_B_DID, vault: vaultBytes }]);
    stop();
  });

  test("rejects unverified non-PLC external sites, ownHost, and closed popups cleanly without getting stuck", async () => {
    const bus = makeMessageBus();
    let popupClosed = false;
    const popup: PopupWindow = {
      get closed() {
        return popupClosed;
      },
      postMessage: () => {},
    };

    const rec = sameReceiver({
      dev: false,
      ownHost: CITY_A_ORIGIN,
      listen: bus.listen,
      pollMs: 20,
      timeoutMs: 40,
      fetch: async (input, init) => {
        const url = String(input);
        if (url.startsWith("https://dead.test/")) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new TypeError("timed out")));
          });
        }
        if (url === "https://external.test/.well-known/zu-login") {
          return new Response("https://external.test/login", { status: 200 });
        }
        if (url === "https://external.test/.well-known/pol-city") {
          return new Response("not a city", { status: 404 });
        }
        if (url === `${CITY_A_ORIGIN}/.well-known/zu-login`) {
          return new Response(`${CITY_A_ORIGIN}/login`, { status: 200 });
        }
        if (url === `${OWN_HOST}/.well-known/zu-login`) {
          return new Response(`${OWN_HOST}/login`, { status: 200 });
        }
        if (url === `${OWN_HOST}/.well-known/pol-city`) {
          return new Response(JSON.stringify({ did: CITY_B_DID, name: "清迈城" }), { status: 200 });
        }
        return new Response("404", { status: 404 });
      },
      openWindow: () => popup,
      resolveIdentity: async (did) => cityIdentity(did, OWN_HOST),
      resolveHandleDid: async () => undefined,
      accept: async () => undefined,
    });

    const stop = rec.start();

    await rec.find("external.test");
    expect(rec.state.getSnapshot()).toEqual({ step: "enter", busy: false });
    expect(rec.said.getSnapshot()).toContain("合法城邦");

    await rec.find("city-a.test");
    expect(rec.state.getSnapshot()).toEqual({ step: "enter", busy: false });
    expect(rec.said.getSnapshot()).toContain("当前所在的城邦");

    await rec.find("dead.test");
    expect(rec.state.getSnapshot()).toEqual({ step: "enter", busy: false });
    expect(rec.said.getSnapshot()).not.toBe("");

    await rec.find("city-b.test");
    expect(rec.state.getSnapshot().step).toBe("ready");
    rec.open();
    expect(rec.state.getSnapshot().step).toBe("waiting");

    popupClosed = true;
    await vi.waitFor(() => expect(rec.state.getSnapshot().step).toBe("ready"));
    expect(rec.said.getSnapshot()).toContain("已关闭");
    stop();
  });
});
