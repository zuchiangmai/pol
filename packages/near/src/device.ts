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

export type { NearArrival, NearOpen, NearPeer, NearPlace, NearRole, NearSendState, NearSession } from "@pol/contract/near";

declare module "cordis" {
  interface Context {
    near: NearService;
  }
  interface Events {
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
const CARD_FRESH_MS = 10 * 60_000;
const CARD_RENEW_MS = CARD_FRESH_MS / 2;
const MAX_BYTES = 64 * 1024 * 1024;
const PATH = "/.well-known/pol-near";
const JSON_TYPE = { "content-type": "application/json" };
const HEX64 = /^[0-9a-f]{64}$/;
const TOPIC = /^[a-z]{0,16}$/;
const CODE = /^(\d{4})?$/;
const CELL = /^([0-9b-hjkmnp-z]{7})?$/;
const NAME_MAX = 40;
const HEADER_MAX = 4096;
const CHECKED_MAX = 500;

type Map_ = Record<string, unknown>;
const isMap = (value: unknown): value is Map_ => value !== null && typeof value === "object" && !Array.isArray(value);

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
  private readonly home: Context;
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

  /**
   * Opens a session: signs and posts this device's card, starts an endpoint,
   * and from then on lists the devices nearby with the same topic open
   * (`onPeers`) and hands on what they send (`onGot`). Only a topic the
   * caller's row grants. Ends with `close`, or when the caller unloads.
   */
  async open(role: NearRole, how: NearOpen = {}): Promise<NearSession> {
    const caller = this.ctx.fiber.name;
    const topic = how.topic ?? "";
    if (role !== "take" && role !== "give") {
      throw new NearError("bad", `${caller} gave the role ${JSON.stringify(role)}`, "Nearby transfer supports only sending and receiving.");
    }
    if (typeof topic !== "string" || !TOPIC.test(topic)) {
      throw new NearError("bad", `${caller} gave the topic ${JSON.stringify(topic)}`, "Invalid Nearby topic.");
    }
    if (!grantedList(grantOf(this.ctx, "near"), "topics").includes(topic)) {
      throw new NearError(
        "deny",
        `${caller} may not open the nearby topic ${JSON.stringify(topic)}`,
        "This app does not have permission to communicate with nearby devices.",
      );
    }
    if (this.s.stopped) throw new NearError("gone", "the near service has stopped", "Nearby transfer has stopped.");
    const me = this.home.keys.did();
    if (me === undefined) {
      await this.home.bail("store/no-identity", `near/${role}`)?.catch(() => {});
      throw new NearError("auth", "the keys are locked", "Sign in with an identity first.");
    }
    const city = this.home.city.now().did;
    if (city === "") throw new NearError("none", "this page is in no city", "This page is not inside any city.");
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

    const sign = (): Promise<{ wire: WireCard; at: number }> => this.card(me, city, endpoint, role, topic, name);
    let card = await sign();
    const post = (): Promise<unknown> => this.post({ card: card.wire, ...where }, signal);
    try {
      await post();
    } catch (err) {
      if ((err as { status?: unknown }).status === 429) {
        throw new NearError(
          "crowded",
          err instanceof Error ? err.message : String(err),
          "Too many devices on this network are using Nearby right now. Try again shortly.",
        );
      }
      throw err;
    }

    const RTC = (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection;
    const dcs = new Map<string, RTCDataChannel>();
    const pcs = new Map<string, RTCPeerConnection>();
    const early = new Map<string, RTCIceCandidateInit[]>();
    const waits = new Set<Held>();
    const datagram = (to: string, bytes: Uint8Array): void => {
      const ch = dcs.get(to);
      if (ch?.readyState !== "open" || ch.bufferedAmount >= 1 << 20) return;
      try {
        ch.send(bytes as Uint8Array<ArrayBuffer>);
      } catch {}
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
        } catch {}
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
      } catch {}
    };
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

    const poll = async (): Promise<void> => {
      let v = "";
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
          if (answer.here !== true) {
            await post();
            v = "";
            continue;
          }
          v = typeof answer.v === "string" || typeof answer.v === "number" ? String(answer.v) : "";
          for (const msg of Array.isArray(answer.msgs) ? answer.msgs : []) void signalled(msg);
          const now = this.now();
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
          throw new NearError(
            "bad",
            `${caller} gave the place ${JSON.stringify(to)}`,
            "Passcode must be four digits and location must be a grid cell.",
          );
        }
        if (stopped || (code === where.code && cell === where.cell)) return;
        where = { code, cell };
        await post();
      },
      send: async (to, data, onState) => {
        if (stopped) throw new NearError("gone", "the session is closed", "Nearby session is closed.");
        if (!peers.has(to)) throw new NearError("gone", `${to} is not listed now`, "The other device is no longer available.");
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
        if (!(bytes instanceof Uint8Array))
          throw new NearError("bad", `${caller} gave something that is not bytes`, "Invalid payload for Nearby transfer.");
        if (bytes.length > MAX_BYTES)
          throw new NearError("big", `${bytes.length} bytes is more than ${MAX_BYTES}`, "Transfers are limited to 64 MB at a time.");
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
          } catch {}
        }
        pcs.clear();
        dcs.clear();
        try {
          await node.close();
        } catch {}
      },
    };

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
      } catch {}
      void fetch(url, { method: "POST", headers: JSON_TYPE, body, keepalive: true }).catch(() => undefined);
    };
    page.addEventListener?.("pagehide", leave);

    if (this.s.stopped) {
      await session.close();
      throw new NearError("gone", "the near service has stopped", "Nearby transfer has stopped.");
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

  private module(): Promise<NearModule> {
    const had = this.s.module;
    if (had) return had;
    const base = (globalThis as { document?: { baseURI?: string } }).document?.baseURI ?? `${this.home.link.origin}/`;
    const url = new URL(this.config.module, base).href;
    const loading: Promise<NearModule> = (this.home.bail("near/module", url) ?? importModule(url)).catch((err: unknown) => {
      if (this.s.module === loading) this.s.module = undefined;
      throw new NearError("none", `${url}: ${err instanceof Error ? err.message : String(err)}`, "The Nearby component failed to load.");
    });
    this.s.module = loading;
    return loading;
  }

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

  private now(): number {
    return this.home.link.hostNow() ?? Date.now();
  }
}

async function importModule(url: string): Promise<NearModule> {
  const loaded = (await import(/* @vite-ignore */ url)) as NearModule & { default?: () => Promise<unknown> };
  await loaded.default?.();
  return loaded;
}
