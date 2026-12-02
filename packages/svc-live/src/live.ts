import { join } from "node:path";
import { field, fields } from "@pol/boot/config";
import { description } from "@pol/contract/svc/live";
import type { Stat, Storage } from "@pol/host";
import { Allowance, isWho, operatedCity, type Provider, provider, StateFile, SvcFailure, ward } from "@pol/svc-kit";
import {
  decode,
  encode,
  fromHex,
  isKey,
  PUBLIC_KEY_LENGTH,
  resolvePath,
  SIGNATURE_LENGTH,
  sha256,
  toHex,
  toMultikey,
  type ValueMap,
  verify,
} from "@pol/zu";
import { BLIND_POINT_LENGTH, BLIND_TOKEN_LENGTH, blindIssue, blindKeyPair, blindVerify } from "@pol/zu/blind";
import type { Context } from "cordis";

export const name = "live";
export const inject = ["svc", "cities", "records"];

const SAY_MAX = 280;
const EVENT_MAX = 600;
const THOUGHT_MAX = 600;

export interface Config {
  /** Maximum anonymous thoughts one blind pass may submit per minute. */
  readonly sayPerMinute: number;
  /** Maximum anonymous like toggles one blind pass may submit per minute. */
  readonly likePerMinute: number;
  /** Maximum blind pass issuances per minute across the city. */
  readonly issuePerMinute: number;
}

export const Config = fields<Config>({
  sayPerMinute: field.integer(1, 10_000, 20),
  likePerMinute: field.integer(1, 10_000, 120),
  issuePerMinute: field.integer(1, 100_000, 300),
});

interface LivePassState {
  readonly v: 1;
  readonly sk: string;
  readonly pk: string;
  readonly issued: Record<string, string>;
}

/** Persistent store holding the city's POPRF keypair and blinded-request issuance hashes. */
export interface BlindPassStore {
  keyPair(): { readonly secretKey: Uint8Array; readonly publicKey: Uint8Array };
  claim(event: string, resident: string, blindedDigestHex: string): "claimed" | "same" | "conflict";
}

function readPassState(raw: unknown): LivePassState | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || typeof o.sk !== "string" || typeof o.pk !== "string") return undefined;
  if (o.issued === null || typeof o.issued !== "object" || Array.isArray(o.issued)) return undefined;
  try {
    if (fromHex(o.sk).length !== BLIND_POINT_LENGTH || fromHex(o.pk).length !== BLIND_POINT_LENGTH) return undefined;
  } catch {
    return undefined;
  }
  const issued: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.issued as Record<string, unknown>)) {
    if (typeof v !== "string") return undefined;
    issued[k] = v;
  }
  return { v: 1, sk: o.sk, pk: o.pk, issued };
}

/** Creates a file-backed `BlindPassStore` using atomic `StateFile` persistence. */
export function fileBlindPassStore(path: string, warn?: (msg: string) => void): BlindPassStore {
  const file = new StateFile<LivePassState>(path, {
    read: readPassState,
    empty: () => {
      const pair = blindKeyPair();
      return { v: 1, sk: toHex(pair.secretKey), pk: toHex(pair.publicKey), issued: {} };
    },
    ...(warn ? { warn } : {}),
  });
  const ensure = (): LivePassState => {
    const hadFile = file.load();
    if (Object.keys(hadFile.issued).length === 0) {
      file.save(hadFile);
    }
    return hadFile;
  };
  return {
    keyPair() {
      const st = ensure();
      return { secretKey: fromHex(st.sk), publicKey: fromHex(st.pk) };
    },
    claim(event, resident, blindedDigestHex) {
      const st = ensure();
      const slot = `${event}\0${resident}`;
      const existing = st.issued[slot];
      if (existing !== undefined) return existing === blindedDigestHex ? "same" : "conflict";
      const next: LivePassState = {
        v: 1,
        sk: st.sk,
        pk: st.pk,
        issued: { ...st.issued, [slot]: blindedDigestHex },
      };
      file.save(next);
      return "claimed";
    },
  };
}

/** Creates an in-memory `BlindPassStore` for tests. */
export function memoryBlindPassStore(pair = blindKeyPair()): BlindPassStore {
  const issued = new Map<string, string>();
  return {
    keyPair: () => pair,
    claim(event, resident, blindedDigestHex) {
      const slot = `${event}\0${resident}`;
      const existing = issued.get(slot);
      if (existing !== undefined) return existing === blindedDigestHex ? "same" : "conflict";
      issued.set(slot, blindedDigestHex);
      return "claimed";
    },
  };
}

function bodyMapOf(
  storage: Storage,
  by: string,
  type: string,
  key: string,
  to: string,
): { readonly at: number; readonly body: Record<string, unknown> } | undefined {
  const store = storage.existing(by);
  if (!store) return undefined;
  const top = resolvePath(store.atPath(type, key), storage.lookup).refersTo;
  if (!top || top.header.to !== to || top.header.body === null) return undefined;
  const bytes = store.getBody(top.header.body);
  if (!bytes) return undefined;
  const decoded = decode(bytes);
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded) || decoded instanceof Uint8Array) return undefined;
  return { at: Number(top.header.at), body: decoded as Record<string, unknown> };
}

/** Checks whether `eventRef` exists in `storage` for `city` and currently has its Live room enabled and uncancelled. */
export function eventLiveInStorage(storage: Storage, city: string, eventRef: string, reviewers: ReadonlySet<string>): boolean {
  const tilde = eventRef.indexOf("~");
  if (tilde <= 0 || tilde >= eventRef.length - 1) return false;
  const host = eventRef.slice(0, tilde);
  const key = eventRef.slice(tilde + 1);
  const base = bodyMapOf(storage, host, "ev/event", key, city);
  if (!base) return false;

  const allowed = new Set<string>([host, ...reviewers]);
  const hostsRec = bodyMapOf(storage, host, "ev/hosts", eventRef, city);
  if (hostsRec && Array.isArray(hostsRec.body.hosts)) {
    for (const h of hostsRec.body.hosts) if (typeof h === "string") allowed.add(h);
  }
  if (Array.isArray(base.body.mods)) {
    for (const m of base.body.mods) if (typeof m === "string") allowed.add(m);
  }

  for (const who of allowed) {
    const trash = bodyMapOf(storage, who, "ev/trash", eventRef, city);
    if (trash && trash.body.on !== false) return false;
  }

  let live = base.body.live === true;
  let state = typeof base.body.state === "string" ? base.body.state : "";
  let cancelled = base.body.cancelled === true;

  const edits: { readonly at: number; readonly body: Record<string, unknown> }[] = [];
  for (const who of allowed) {
    const edit = bodyMapOf(storage, who, "ev/edit", eventRef, city);
    if (edit) edits.push(edit);
  }
  edits.sort((a, b) => a.at - b.at);
  for (const edit of edits) {
    if (typeof edit.body.live === "boolean") live = edit.body.live;
    if (typeof edit.body.state === "string") state = edit.body.state;
    if (typeof edit.body.cancelled === "boolean") cancelled = edit.body.cancelled;
  }

  return live && !cancelled && state !== "cancelled" && state !== "removed";
}

export interface LiveServiceOptions {
  readonly city: string;
  readonly config: Config;
  readonly store: BlindPassStore;
  readonly isResident: (asker: string | undefined) => boolean;
  readonly isClosed: () => boolean;
  readonly isEventLive: (eventRef: string) => boolean;
  readonly readCityRecord: (type: string, key: string) => Record<string, unknown> | undefined;
  readonly putCityRecord: (type: string, key: string, body: ValueMap) => Promise<Stat>;
  readonly now?: () => number;
}

function assertGoodEvent(event: string, isClosed: () => boolean, isEventLive: (id: string) => boolean): void {
  if (isClosed()) throw new SvcFailure("closed", "the city is closed");
  if (event === "" || event.length > EVENT_MAX || !event.includes("~")) throw new SvcFailure("bad", "invalid event ref");
  if (!isEventLive(event)) throw new SvcFailure("off", "live room is not enabled for this event");
}

function assertUnauthenticated(asker: string | undefined): void {
  if (asker !== undefined) throw new SvcFailure("bad", "anonymous live calls must not carry caller authentication");
}

function verifyPass(event: string, secretKey: Uint8Array, pub: Uint8Array, token: Uint8Array, sig: Uint8Array, action: ValueMap): string {
  if (pub.length !== PUBLIC_KEY_LENGTH || token.length !== BLIND_TOKEN_LENGTH || sig.length !== SIGNATURE_LENGTH) {
    throw new SvcFailure("bad", "invalid blind pass dimensions");
  }
  if (!blindVerify(event, secretKey, pub, token)) {
    throw new SvcFailure("deny", "invalid blind pass token");
  }
  if (!verify(pub, encode(action), sig)) {
    throw new SvcFailure("deny", "invalid alias signature");
  }
  return toMultikey(pub);
}

/** Builds the `live` blind-signature service provider for `zu-svc`. */
export function liveProvider(opts: LiveServiceOptions): Provider {
  const now = opts.now ?? Date.now;
  const minute = new Allowance(60_000, now);

  return provider(
    description,
    {
      async key() {
        const { publicKey } = opts.store.keyPair();
        return { pk: publicKey };
      },

      async issue(input, ctx) {
        const asker = ctx.asker;
        if (!asker) throw new SvcFailure("deny", "resident authentication required");
        assertGoodEvent(input.event, opts.isClosed, opts.isEventLive);
        if (input.blinded.length !== BLIND_POINT_LENGTH) throw new SvcFailure("bad", "blinded element must be 32 bytes");
        minute.take(["issue:city", opts.config.issuePerMinute]);

        const { secretKey, publicKey } = opts.store.keyPair();
        const digest = toHex(sha256(input.blinded));
        let evaluation: { readonly evaluated: Uint8Array; readonly proof: Uint8Array };
        try {
          evaluation = blindIssue(input.event, secretKey, input.blinded);
        } catch {
          throw new SvcFailure("bad", "malformed blinded element");
        }
        const status = opts.store.claim(input.event, asker, digest);
        if (status === "conflict") {
          throw new SvcFailure("already", "resident already claimed an anonymous pass for this event");
        }
        return { evaluated: evaluation.evaluated, proof: evaluation.proof, pk: publicKey };
      },

      async say(input, ctx) {
        assertUnauthenticated(ctx.asker);
        assertGoodEvent(input.event, opts.isClosed, opts.isEventLive);
        const text = input.text.trim().slice(0, SAY_MAX);
        if (text === "") throw new SvcFailure("bad", "thought text is empty");
        if (!isKey(input.key)) throw new SvcFailure("bad", "invalid record key");
        const re = input.re;
        if (re !== undefined && (re === "" || re.length > THOUGHT_MAX || !re.includes("~"))) {
          throw new SvcFailure("bad", "invalid thought ref");
        }

        const { secretKey } = opts.store.keyPair();
        const seat = verifyPass(input.event, secretKey, input.pub, input.token, input.sig, {
          $type: "live/anon-say",
          event: input.event,
          key: input.key,
          text,
          ...(re === undefined ? {} : { re }),
        });

        const existing = opts.readCityRecord("live/say", input.key);
        if (existing) {
          if (existing.seat === seat && existing.event === input.event && existing.text === text && existing.re === re) {
            return { ref: `${opts.city}~${input.key}`, key: input.key };
          }
          throw new SvcFailure("deny", "record key already used");
        }

        minute.take([`say:${seat}`, opts.config.sayPerMinute]);
        const word = await opts.putCityRecord("live/say", input.key, {
          event: input.event,
          text,
          ...(re === undefined ? {} : { re }),
          anon: true,
          seat,
        });
        if (word !== "ok") throw new SvcFailure("busy", `could not keep thought: ${word}`);
        return { ref: `${opts.city}~${input.key}`, key: input.key };
      },

      async like(input, ctx) {
        assertUnauthenticated(ctx.asker);
        assertGoodEvent(input.event, opts.isClosed, opts.isEventLive);
        if (input.thought === "" || input.thought.length > THOUGHT_MAX || !input.thought.includes("~")) {
          throw new SvcFailure("bad", "invalid thought ref");
        }
        const at = Number(input.at);
        if (!Number.isSafeInteger(at) || at <= 0) throw new SvcFailure("bad", "invalid timestamp");

        const { secretKey } = opts.store.keyPair();
        const seat = verifyPass(input.event, secretKey, input.pub, input.token, input.sig, {
          $type: "live/anon-lean",
          event: input.event,
          thought: input.thought,
          on: input.on,
          at,
        });

        const leanKey = `${input.thought}:${seat}`;
        if (!isKey(leanKey)) throw new SvcFailure("bad", "like key exceeds protocol limits");

        const existing = opts.readCityRecord("live/lean", leanKey);
        if (existing) {
          const prevAt = typeof existing.at === "number" ? existing.at : 0;
          const prevOn = existing.off !== true;
          if (prevAt === at && prevOn === input.on) return { ok: true };
          if (at <= prevAt) throw new SvcFailure("stale", "like update is older than latest state");
        }

        minute.take([`like:${seat}`, opts.config.likePerMinute]);
        const body: ValueMap = input.on
          ? { event: input.event, thought: input.thought, seat, at }
          : { event: input.event, thought: input.thought, seat, at, off: true };
        const word = await opts.putCityRecord("live/lean", leanKey, body);
        if (word !== "ok") throw new SvcFailure("busy", `could not keep like: ${word}`);
        return { ok: true };
      },
    },
    undefined,
    {
      issue: ward((asker) => opts.isResident(asker), ["resident"], "only residents may claim a live pass"),
    },
  );
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const safeCity = city.replace(/[^A-Za-z0-9._-]/g, "_");
  const storePath = join(ctx.records.storage.root, "live", `${safeCity}.json`);
  const log = ctx.logger("svc.live");
  const store = fileBlindPassStore(storePath, (msg) => log.warn(msg));
  ctx.svc.provide(
    city,
    liveProvider({
      city,
      config,
      store,
      isResident: (asker) => isWho(ctx, city, asker, "resident"),
      isClosed: () => ctx.cities.closedAt() !== undefined,
      isEventLive: (eventRef) => {
        const state = ctx.cities.state(city);
        const reviewers = new Set<string>();
        for (const [did, roles] of state.roles) {
          if (roles.has("coordinator") || roles.has("curator")) reviewers.add(did);
        }
        return eventLiveInStorage(ctx.records.storage, city, eventRef, reviewers);
      },
      readCityRecord: (type, key) => bodyMapOf(ctx.records.storage, city, type, key, city)?.body,
      putCityRecord: (type, key, body) => ctx.cities.put(type, key, body),
    }),
  );
}

export { description };
