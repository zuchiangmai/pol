// 同网 (nearby), `ctx.near`: devices in one place with the same page open see
// each other and hand each other bytes, with no QR code (V0.2's near service,
// ported; like Snapdrop or WeChat's face-to-face group). Two halves:
//
//   Who sees whom. The city's host (/.well-known/pol-near) puts together the
//   devices on one network (the same public address), or, once the person
//   types a four-digit code, the devices with that code on one network or near
//   each other (a geohash cell of about 150 m: a VPN breaks the first, not the
//   second). What a device posts is a card its person signs, "I am this DID,
//   and this time my endpoint is this key"; it is never written to the store.
//   The host checks it, and this device checks every other card again before
//   it lists anyone: the host can hold a card back, but it cannot pass one
//   person off as another.
//
//   How bytes go. An iroh endpoint, from V0.2's wasm (apps/web/public/near).
//   It dials the other's endpoint, a public key; what goes is end-to-end
//   encrypted. Two paths: the iroh relay behind the city's host
//   (<origin>/relay), always there; and on one Wi-Fi a WebRTC data channel set
//   up here, signalled through the host's mailbox, which iroh takes as a
//   direct path. No STUN server is asked: the page tells no third party its
//   address, so only devices on one network connect directly.
//
// An endpoint is new each time a session opens and is dropped when it closes;
// it is not tied to the identity for long. The host's relay admits only the
// endpoints whose card is posted, so the card goes before the endpoint starts.
//
// Grants come from the caller's row: `intercept.near.topics` lists the topics
// it may open (`local` for 在地传输), judged in `open`. The card is signed with
// this row's own grant, `keys.types: ["near/card"]`. Apps see only `open`; a
// session closes when the app that opened it unloads, or when this service goes.

import { field, fields } from "@pol/boot/config";
import { grantedList, grantOf } from "@pol/boot/grant";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppNear } from "@pol/contract/app";
import { type NextStep, stepOf } from "@pol/contract/link";
import type { NearArrival, NearOpen, NearPeer, NearRole, NearSendState, NearSession } from "@pol/contract/near";
import type {} from "@pol/device";
import { base64urlDecode, base64urlEncode, bodyCid, Cid, decodeHeader, encode, type Header } from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

// What the contract keeps for an app and the kernel both, given here too.
export type { NearArrival, NearOpen, NearPeer, NearPlace, NearRole, NearSendState, NearSession } from "@pol/contract/near";

declare module "cordis" {
  interface Context {
    near: NearService;
  }
  interface Events {
    /**
     * A capability event: a plugin that has the iroh endpoint's module another
     * way gives it (a test's stand-in); undefined leaves it to loading the URL.
     */
    "near/module"(url: string): Promise<NearModule> | undefined;
  }
}

export interface NearConfig {
  /** The iroh endpoint's script (wasm-bindgen's glue, its .wasm beside it), relative to the page. Loaded when a session first opens. */
  readonly module: string;
  /** How long a send waits for a direct channel before it goes by the relay; iroh moves over if the channel opens later. */
  readonly directMs: number;
  /** How long to wait before asking the host again after a poll failed. */
  readonly retryMs: number;
  /** How long one poll may take: the host answers within 25 seconds. */
  readonly pollMs: number;
}

/** One endpoint of the module: wasm/near's Near. */
export interface NearNode {
  /** A packet that came over the data channel from `from`. */
  datagram(from: string, data: Uint8Array): void;
  /** The next thing handed over; rejects once the endpoint is closed. */
  next(): Promise<{ readonly from: string; readonly data: Uint8Array; readonly via: string }>;
  /** Hands `data` to `to`; `direct` says the data channel to it is open. Resolves with the way it went. */
  send(to: string, direct: boolean, data: Uint8Array): Promise<string>;
  close(): Promise<void>;
}

/** What the module gives: wasm/near's exports, after its wasm is loaded. */
export interface NearModule {
  /** A new endpoint key, 32 bytes. */
  new_key(): Uint8Array;
  /** The endpoint of a key: its public key, 64 lowercase hex. */
  id_of(secret: Uint8Array): string;
  readonly Near: {
    /** Starts an endpoint on the relay at `relay`; `send` puts one packet on the data channel to a device. */
    start(relay: string, send: (to: string, bytes: Uint8Array) => void, secret: Uint8Array): Promise<NearNode>;
  };
}

export class NearError extends Error {
  override name = "NearError";
  /**
   * Why: "deny" (no grant), "bad" (a role, topic, place or data it cannot
   * take), "auth" (no identity unlocked), "none" (no city, or no module),
   * "gone" (that device is not listed, or the session is closed), "big".
   */
  readonly word: string;
  readonly step: NextStep;
  /** For whoever repairs it; `message` is for the person. */
  readonly detail: string;
  constructor(word: string, detail: string, message: string) {
    super(message);
    this.word = word;
    this.step = stepOf(word);
    this.detail = detail;
  }
}

/** The type of the card a device posts. */
export const NEAR_CARD = "near/card";
/** A card counts for this long either side of now. */
const CARD_FRESH_MS = 10 * 60_000;
/** A session signs its card again at this age, so that it does not go stale while the page stays open. */
const CARD_RENEW_MS = CARD_FRESH_MS / 2;
/** The most one send carries: what the other endpoint reads at once (wasm/near's MAX). */
const MAX_BYTES = 64 * 1024 * 1024;
const PATH = "/.well-known/pol-near";
const JSON_TYPE = { "content-type": "application/json" };
const HEX64 = /^[0-9a-f]{64}$/;
const TOPIC = /^[a-z]{0,16}$/;
const CODE = /^(\d{4})?$/;
const CELL = /^([0-9b-hjkmnp-z]{7})?$/;
const NAME_MAX = 40;
const HEADER_MAX = 4096;
/** The most signatures a service remembers having checked. */
const CHECKED_MAX = 500;

type Map_ = Record<string, unknown>;
const isMap = (value: unknown): value is Map_ => value !== null && typeof value === "object" && !Array.isArray(value);

/** A card as it goes over the wire: its header in DRISL, base64url, and its body. */
interface WireCard {
  readonly header: string;
  readonly body: { readonly endpoint: string; readonly role: NearRole; readonly topic: string; readonly name: string };
}

interface Held {
  readonly to: string;
  end(open: boolean): void;
}

export class NearService extends Service implements AppFacing, AppNear {
  static readonly about = { title: "同网", summary: "发现同一网络或附近的设备，端到端加密传输", version: VERSION };

  static readonly inject = ["link", "keys", "store", "city"];

  static readonly Config = fields<NearConfig>({
    module: field.string("/near/near.js"),
    directMs: field.integer(0, 60_000, 2_500),
    retryMs: field.integer(1, 600_000, 1_500),
    pollMs: field.integer(1_000, 600_000, 35_000),
  });

  readonly [appSurface] = ["open"];
  private readonly config: NearConfig;
  /** The context this service was made in: its signing grant, its requests and its logs belong to it, not to a caller. */
  private readonly home: Context;
  // One object for what changes, so that a call made for another plugin (on
  // an object derived from this one) reads and writes the same state.
  private readonly s: {
    module: Promise<NearModule> | undefined;
    live: Set<NearSession>;
    /** Card signatures that checked, by the card's header text. */
    checked: Map<string, Promise<boolean>>;
    stopped: boolean;
  };

  constructor(ctx: Context, config: NearConfig) {
    super(ctx, "near");
    this.home = ctx;
    this.config = config;
    this.s = { module: undefined, live: new Set(), checked: new Map(), stopped: false };
    ctx.effect(
      () => () => {
        this.s.stopped = true;
        for (const session of [...this.s.live]) void session.close();
        this.s.live.clear();
        this.s.checked.clear();
      },
      "near",
    );
  }

  // ------------------------------------------------------------ for apps

  /**
   * Opens a session: signs and posts this device's card, starts an endpoint,
   * and from then on lists the devices nearby with the same topic open
   * (`onPeers`) and hands on what they send (`onGot`). Only a topic the
   * caller's row grants. Ends with `close`, or when the caller unloads.
   */
  async open(role: NearRole, how: NearOpen = {}): Promise<NearSession> {
    // `this.ctx` is the caller's context, so the check is per plugin.
    const caller = this.ctx.fiber.name;
    const topic = how.topic ?? "";
    if (role !== "take" && role !== "give") {
      throw new NearError("bad", `${caller} gave the role ${JSON.stringify(role)}`, "同网只有收和递两种。");
    }
    if (typeof topic !== "string" || !TOPIC.test(topic)) {
      throw new NearError("bad", `${caller} gave the topic ${JSON.stringify(topic)}`, "这不是一个同网的话题。");
    }
    if (!grantedList(grantOf(this.ctx, "near"), "topics").includes(topic)) {
      throw new NearError(
        "deny",
        `${caller} may not open the nearby topic ${JSON.stringify(topic)}`,
        "这个应用没有和附近的设备收发的授权。",
      );
    }
    if (this.s.stopped) throw new NearError("gone", "the near service has stopped", "同网已经停了。");
    const me = this.home.keys.did();
    if (me === undefined) {
      // Sending or taking nearby is done as the person: they are asked for an identity first, where the page can ask,
      // as the store asks before it refuses a write (records.ts).
      await this.home.bail("store/no-identity", `near/${role}`)?.catch(() => {});
      throw new NearError("auth", "the keys are locked", "要先有身份。");
    }
    const city = this.home.city.now().did;
    if (city === "") throw new NearError("none", "this page is in no city", "这一页不在任何一座城里。");
    const onPeers = typeof how.onPeers === "function" ? how.onPeers : () => {};
    const onGot = typeof how.onGot === "function" ? how.onGot : () => {};

    const wasm = await this.module();
    const secret = wasm.new_key();
    const endpoint = wasm.id_of(secret);
    const name = await this.nameOf(me, city);
    const link = this.home.link;
    const ctrl = new AbortController();
    const { signal } = ctrl;
    const mine = { did: me, city, endpoint, topic };
    let stopped = false;
    let where = { code: "", cell: "" };
    let peers = new Map<string, NearPeer>();
    let unbind = (): void => {};

    // The card first, then the endpoint: the relay admits only an endpoint whose card is posted.
    const sign = (): Promise<{ wire: WireCard; at: number }> => this.card(me, city, endpoint, role, topic, name);
    let card = await sign();
    const post = (): Promise<unknown> => this.post({ card: card.wire, ...where }, signal);
    try {
      await post();
    } catch (err) {
      // 429: as many devices as may see one another on this network already do (host.ts "crowded").
      if ((err as { status?: unknown }).status === 429) {
        throw new NearError("crowded", err instanceof Error ? err.message : String(err), "这个网络上打开同网的设备太多了，请稍后再试。");
      }
      throw err;
    }

    // ---------------- the direct path: WebRTC data channels, unordered, never sent again
    const RTC = (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection;
    const dcs = new Map<string, RTCDataChannel>();
    const pcs = new Map<string, RTCPeerConnection>();
    /** Candidates that came before the offer or answer they belong to. */
    const early = new Map<string, RTCIceCandidateInit[]>();
    /** Sends waiting for a data channel to open. */
    const waits = new Set<Held>();
    // iroh calls this to put a packet on the direct path: with no open channel, or a full one, the packet is
    // dropped, as UDP drops it; QUIC sends it again.
    const datagram = (to: string, bytes: Uint8Array): void => {
      const ch = dcs.get(to);
      if (ch?.readyState !== "open" || ch.bufferedAmount >= 1 << 20) return;
      try {
        ch.send(bytes as Uint8Array<ArrayBuffer>);
      } catch {
        // the channel has just closed
      }
    };
    let node: NearNode;
    try {
      node = await wasm.Near.start(`${link.origin}/`, datagram, secret);
    } catch (err) {
      void this.post({ bye: endpoint }).catch(() => undefined);
      throw err;
    }

    const say = (to: string, msg: Map_): void => {
      void link
        .request(
          `${PATH}/${to}`,
          { method: "POST", headers: JSON_TYPE, body: JSON.stringify({ from: endpoint, ...msg }) },
          { retry: false },
        )
        .catch(() => undefined);
    };
    const wire = (to: string, ch: RTCDataChannel): void => {
      ch.binaryType = "arraybuffer";
      ch.onmessage = (e: MessageEvent) => {
        try {
          node.datagram(to, new Uint8Array(e.data as ArrayBuffer));
        } catch {
          // the endpoint is closed
        }
      };
      ch.onopen = () => {
        dcs.set(to, ch);
        for (const wait of [...waits]) if (wait.to === to) wait.end(true);
      };
      ch.onclose = () => {
        if (dcs.get(to) === ch) dcs.delete(to);
      };
    };
    const connection = (to: string): RTCPeerConnection => {
      const had = pcs.get(to);
      if (had) return had;
      const p = new (RTC as typeof RTCPeerConnection)({ iceServers: [] });
      pcs.set(to, p);
      p.onicecandidate = (e) => {
        if (e.candidate) say(to, { ice: e.candidate.toJSON() });
      };
      p.ondatachannel = (e) => wire(to, e.channel);
      p.onconnectionstatechange = () => {
        if (p.connectionState !== "failed" && p.connectionState !== "closed") return;
        if (pcs.get(to) === p) pcs.delete(to);
        dcs.delete(to);
      };
      return p;
    };
    const flush = async (from: string, p: RTCPeerConnection): Promise<void> => {
      for (const ice of early.get(from) ?? []) await p.addIceCandidate(ice).catch(() => undefined);
      early.delete(from);
    };
    const sessionDesc = (value: unknown): RTCSessionDescriptionInit | undefined => {
      if (!isMap(value)) return undefined;
      const type = value.type;
      if (type !== "offer" && type !== "answer" && type !== "pranswer" && type !== "rollback") return undefined;
      if (value.sdp !== undefined && typeof value.sdp !== "string") return undefined;
      return value.sdp === undefined ? { type } : { type, sdp: value.sdp };
    };
    const signalled = async (msg: unknown): Promise<void> => {
      if (!RTC || stopped || !isMap(msg) || typeof msg.from !== "string" || !HEX64.test(msg.from)) return;
      const from = msg.from;
      try {
        const offer = sessionDesc(msg.offer);
        const answer = sessionDesc(msg.answer);
        if (offer) {
          const p = connection(from);
          await p.setRemoteDescription(offer);
          await p.setLocalDescription(await p.createAnswer());
          say(from, { answer: p.localDescription?.toJSON() });
          await flush(from, p);
        } else if (answer) {
          const p = pcs.get(from);
          if (p && !p.currentRemoteDescription) {
            await p.setRemoteDescription(answer);
            await flush(from, p);
          }
        } else if (isMap(msg.ice)) {
          const ice = msg.ice as RTCIceCandidateInit;
          const p = pcs.get(from);
          if (p?.currentRemoteDescription) await p.addIceCandidate(ice).catch(() => undefined);
          else early.set(from, [...(early.get(from) ?? []), ice].slice(-32));
        }
      } catch {
        // This round did not settle a channel: this time the bytes go by the relay.
      }
    };
    /** Opens a data channel to `to` if none is open: true once it is, false after `directMs`. */
    const direct = (to: string): Promise<boolean> => {
      if (dcs.get(to)?.readyState === "open") return Promise.resolve(true);
      if (!RTC || stopped) return Promise.resolve(false);
      if (!pcs.has(to)) {
        try {
          const p = connection(to);
          wire(to, p.createDataChannel("near", { ordered: false, maxRetransmits: 0 }));
          p.createOffer()
            .then((offer) => p.setLocalDescription(offer))
            .then(() => say(to, { offer: p.localDescription?.toJSON() }))
            .catch(() => undefined);
        } catch {
          return Promise.resolve(false);
        }
      }
      return new Promise((resolve) => {
        const wait: Held = {
          to,
          end: (open) => {
            clearTimeout(timer);
            waits.delete(wait);
            resolve(open);
          },
        };
        const timer = setTimeout(() => wait.end(false), this.config.directMs);
        waits.add(wait);
      });
    };

    const tell = (fn: () => void): void => {
      try {
        fn();
      } catch (err) {
        this.home.logger("near").warn(err);
      }
    };
    const nap = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
      });

    // ---------------- who is here: asked all along; each poll also counts as being here
    // The host tells what changed since the last answer this device took (`d`, ../room.ts "room"): only the cards
    // that changed are checked here, and the list is kept here between answers. A card that is not renewed goes once
    // it is too old, as the host's own does.
    const poll = async (): Promise<void> => {
      let v = "";
      /** When each listed device's card was signed. */
      const signedAt = new Map<string, number>();
      while (!stopped) {
        try {
          if (this.now() - card.at >= CARD_RENEW_MS) {
            card = await sign();
            await post();
          }
          const res = await link.request(
            `${PATH}?me=${endpoint}&d=${encodeURIComponent(v)}`,
            {},
            {
              retry: false,
              deadlineMs: this.config.pollMs,
              signal,
            },
          );
          const answer: unknown = await res.json();
          if (stopped) return;
          if (!isMap(answer)) throw new Error("the host's answer is not a map");
          // The host has forgotten this device (it restarted, or the card went stale there): post the card again.
          if (answer.here !== true) {
            await post();
            v = "";
            continue;
          }
          v = typeof answer.v === "string" || typeof answer.v === "number" ? String(answer.v) : "";
          for (const msg of Array.isArray(answer.msgs) ? answer.msgs : []) void signalled(msg);
          const now = this.now();
          // A host that tells the whole list each time (before `d`) is read as a list that starts over.
          const whole = !Array.isArray(answer.add) && Array.isArray(answer.peers);
          const next = answer.full === true || whole ? new Map<string, NearPeer>() : new Map(peers);
          if (next.size === 0) signedAt.clear();
          for (const gone of Array.isArray(answer.gone) ? answer.gone : []) {
            if (typeof gone !== "string") continue;
            next.delete(gone);
            signedAt.delete(gone);
          }
          for (const raw of Array.isArray(answer.add) ? answer.add : whole ? (answer.peers as unknown[]) : []) {
            const checked = await this.peerOf(raw, mine, now);
            const named = isMap(raw) && isMap(raw.card) && isMap(raw.card.body) ? raw.card.body.endpoint : undefined;
            if (checked) {
              next.set(checked.peer.endpoint, checked.peer);
              signedAt.set(checked.peer.endpoint, checked.at);
            } else if (typeof named === "string") {
              // Its new card does not check: it is not listed on its old one either.
              next.delete(named);
              signedAt.delete(named);
            }
          }
          for (const [ep, at] of signedAt) {
            if (Math.abs(now - at) < CARD_FRESH_MS) continue;
            next.delete(ep);
            signedAt.delete(ep);
          }
          if (stopped) return;
          peers = next;
          tell(() => onPeers([...next.values()]));
        } catch {
          if (stopped) return;
          await nap(this.config.retryMs);
        }
      }
    };

    // ---------------- what comes in: only from a device whose card checked and is listed now
    const receive = async (): Promise<void> => {
      while (!stopped) {
        let got: Awaited<ReturnType<NearNode["next"]>>;
        try {
          got = await node.next();
        } catch {
          return;
        }
        const peer = peers.get(got.from);
        if (!peer || stopped) continue;
        const arrival: NearArrival = { who: peer.who, name: peer.name, endpoint: got.from, data: got.data, via: got.via };
        tell(() => onGot(arrival));
      }
    };

    const session: NearSession = {
      place: async (to = {}) => {
        const code = to.code ?? "";
        const cell = to.cell ?? "";
        if (typeof code !== "string" || !CODE.test(code) || typeof cell !== "string" || !CELL.test(cell)) {
          throw new NearError("bad", `${caller} gave the place ${JSON.stringify(to)}`, "口令是四位数字，位置是一个格子。");
        }
        if (stopped || (code === where.code && cell === where.cell)) return;
        where = { code, cell };
        await post();
      },
      send: async (to, data, onState) => {
        if (stopped) throw new NearError("gone", "the session is closed", "同网已经关了。");
        if (!peers.has(to)) throw new NearError("gone", `${to} is not listed now`, "对方已经不在了。");
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
        if (!(bytes instanceof Uint8Array))
          throw new NearError("bad", `${caller} gave something that is not bytes`, "这不是可以递的东西。");
        if (bytes.length > MAX_BYTES) throw new NearError("big", `${bytes.length} bytes is more than ${MAX_BYTES}`, "一次最多递 64 MB。");
        const state = (s: NearSendState, share?: number, via?: string): void => {
          if (typeof onState === "function") tell(() => onState(s, share, via));
        };
        state("connecting");
        const open = await direct(to);
        state("sending", 0, open ? "direct" : "relay");
        const via = await node.send(to, open, bytes);
        state("done", 1, via);
        return via;
      },
      close: async () => {
        if (stopped) return;
        stopped = true;
        this.s.live.delete(session);
        ctrl.abort();
        unbind();
        page.removeEventListener?.("pagehide", leave);
        for (const wait of [...waits]) wait.end(false);
        void this.post({ bye: endpoint }).catch(() => undefined);
        for (const p of pcs.values()) {
          try {
            p.close();
          } catch {
            // closed already
          }
        }
        pcs.clear();
        dcs.clear();
        try {
          await node.close();
        } catch {
          // closed already
        }
      },
    };

    // The page going away (a reload, another address, the tab closed) says bye while it still can: a fetch started
    // as the page unloads is cut, and the others would list this device twice, its old endpoint and its new one, until
    // the host's time for an endpoint that stopped asking runs out.
    const page = globalThis as {
      addEventListener?: (type: string, fn: () => void) => void;
      removeEventListener?: (type: string, fn: () => void) => void;
      navigator?: { sendBeacon?: (url: string, data: Blob) => boolean };
    };
    const leave = (): void => {
      if (stopped) return;
      const url = `${link.origin}${PATH}`;
      const body = JSON.stringify({ bye: endpoint });
      try {
        if (page.navigator?.sendBeacon?.(url, new Blob([body], { type: "application/json" }))) return;
      } catch {
        // no beacon here: the plain request below
      }
      void fetch(url, { method: "POST", headers: JSON_TYPE, body, keepalive: true }).catch(() => undefined);
    };
    page.addEventListener?.("pagehide", leave);

    // The session ends with the caller, and with this service.
    if (this.s.stopped) {
      await session.close();
      throw new NearError("gone", "the near service has stopped", "同网已经停了。");
    }
    try {
      unbind = this.ctx.effect(() => () => void session.close(), "near.open");
    } catch (err) {
      await session.close();
      throw err;
    }
    this.s.live.add(session);
    void poll();
    void receive();
    return session;
  }

  // -------------------------------------------------------------- inside

  /** The module, loaded once, the first time a session opens; a load that failed is tried again next time. */
  private module(): Promise<NearModule> {
    const had = this.s.module;
    if (had) return had;
    const base = (globalThis as { document?: { baseURI?: string } }).document?.baseURI ?? `${this.home.link.origin}/`;
    const url = new URL(this.config.module, base).href;
    const loading: Promise<NearModule> = (this.home.bail("near/module", url) ?? importModule(url)).catch((err: unknown) => {
      if (this.s.module === loading) this.s.module = undefined;
      throw new NearError("none", `${url}: ${err instanceof Error ? err.message : String(err)}`, "同网的组件没有载入。");
    });
    this.s.module = loading;
    return loading;
  }

  /** Signs this device's card with this row's grant: by the person, to the city, at the endpoint. Never written. */
  private async card(
    me: string,
    city: string,
    endpoint: string,
    role: NearRole,
    topic: string,
    name: string,
  ): Promise<{ wire: WireCard; at: number }> {
    const body = { endpoint, role, topic, name };
    const at = this.now();
    const header = await this.home.keys.sign({ by: me, to: city, type: NEAR_CARD, key: endpoint, at, prev: [], body: bodyCid(body) }, body);
    return { wire: { header: base64urlEncode(encode(header)), body }, at };
  }

  private post(body: Map_, signal?: AbortSignal): Promise<Response> {
    return this.home.link.request(
      PATH,
      { method: "POST", headers: JSON_TYPE, body: JSON.stringify(body) },
      { retry: false, ...(signal ? { signal } : {}) },
    );
  }

  /** The person's own name as the city shows it: the name on their newest site/card; "" when there is none. */
  private async nameOf(me: string, city: string): Promise<string> {
    try {
      let best: { at: number; name: string } | undefined;
      for (const r of await this.home.store.query({ by: me, to: city, type: "site/card" })) {
        const name = r.body?.name;
        const at = Number(r.header.at);
        if (typeof name === "string" && name !== "" && (best === undefined || at > best.at)) best = { at, name };
      }
      return best?.name.slice(0, NAME_MAX) ?? "";
    } catch {
      return "";
    }
  }

  /**
   * A device as the host lists it, when its card checks: a near/card to this
   * city, signed by its DID's key, fresh, for its endpoint, with the body its
   * header names, the same topic, and not this device or this person.
   */
  private async peerOf(
    raw: unknown,
    mine: { did: string; city: string; endpoint: string; topic: string },
    now: number,
  ): Promise<{ peer: NearPeer; at: number } | undefined> {
    if (!isMap(raw) || !isMap(raw.card)) return undefined;
    const { header: text, body } = raw.card;
    if (typeof text !== "string" || text.length > HEADER_MAX || !isMap(body)) return undefined;
    if (!Object.values(body).every((x) => typeof x === "string")) return undefined;
    const { endpoint, role, topic, name } = body as Record<string, string | undefined>;
    if (endpoint === undefined || !HEX64.test(endpoint) || (role !== "take" && role !== "give")) return undefined;
    if (topic !== mine.topic || endpoint === mine.endpoint) return undefined;
    let header: Header | string;
    try {
      header = decodeHeader(base64urlDecode(text));
    } catch {
      return undefined;
    }
    if (typeof header === "string") return undefined;
    if (header.type !== NEAR_CARD || header.key !== endpoint || header.to !== mine.city || header.by === mine.did) return undefined;
    if (!(header.body instanceof Cid) || !header.body.equals(bodyCid(body as Record<string, string>))) return undefined;
    const at = Number(header.at);
    if (!Number.isFinite(at) || Math.abs(now - at) >= CARD_FRESH_MS) return undefined;
    if (!(await this.signed(text, header))) return undefined;
    return {
      peer: { endpoint, who: header.by, name: (name ?? "").slice(0, NAME_MAX), role, topic, how: raw.how === "geo" ? "geo" : "net" },
      at,
    };
  }

  /** Whether a card's signature checks against its signer's DID document; a yes is remembered, a no is asked again. */
  private signed(text: string, header: Header): Promise<boolean> {
    const had = this.s.checked.get(text);
    if (had) return had;
    if (this.s.checked.size >= CHECKED_MAX) this.s.checked.clear();
    const checking = this.home.store.verify(header).then(
      (ok) => {
        if (!ok) this.s.checked.delete(text);
        return ok;
      },
      () => {
        this.s.checked.delete(text);
        return false;
      },
    );
    this.s.checked.set(text, checking);
    return checking;
  }

  /** Now, by the host's clock where it is known: the host and the others judge a card's age by theirs. */
  private now(): number {
    return this.home.link.hostNow() ?? Date.now();
  }
}

/** Loads the module from its URL and its wasm from beside it. */
async function importModule(url: string): Promise<NearModule> {
  const loaded = (await import(/* @vite-ignore */ url)) as NearModule & { default?: () => Promise<unknown> };
  await loaded.default?.();
  return loaded;
}
