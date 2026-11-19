// V0.2's inbox (lib/health/inbox.ts) over pol's records. V0.2 polled its lab
// backend for results sealed to the person's key and checked the signature
// inside each; in pol a result is a health/result record to the person,
// signed by the desk's staff and checked by pol's store (market/health-desk
// writes it). Here each one not yet taken is opened with the person's key
// (HPKE, V0.2's info "sibian-health-1"), checked for V0.2's result shape,
// that it is for this person (uid: the SHA-256 of their DID, as in their
// code) and that the staff named inside (sig.by) signed the record, then kept
// in the database and noted as taken on this device. One that cannot be
// opened or is not such a result is dropped and counted, as V0.2 did.

import type { HealthApi, HealthResult } from "@pol/app-kit/views/health";
import type { Inbox, InboxState, Ingest, Phase, PollResult } from "./lib/health/inbox.ts";
import { hpkeOpen } from "./lib/health/proto/hpke.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { unb64url } from "./lib/v02/sign.js";
import { uidOf } from "./pol-keys.ts";

const INFO = new TextEncoder().encode("sibian-health-1");
const MAX_CT = 8 * 1024 * 1024;
const SRC = /^(lab|staff|room):[a-z0-9-]{1,64}$/;

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);

/**
 * V0.2's result document (proto/result.ts) as pol's desk seals it: `sig` is `{by}`, the staff's DID, and must be the
 * record's signer. `uid` is the person's (uidOf). Null: not a result for this person from this signer.
 */
export function resultDoc(plain: Uint8Array, uid: string, by: string): Record<string, unknown> | null {
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null;
  }
  if (!isObj(doc) || doc.v !== 1 || typeof doc.uid !== "string" || doc.uid.toLowerCase() !== uid) return null;
  if (!isObj(doc.sig) || doc.sig.by !== by || Object.keys(doc.sig).length !== 1) return null;
  if (typeof doc.id !== "string" || typeof doc.src !== "string" || !SRC.test(doc.src) || typeof doc.at !== "number" || !Array.isArray(doc.obs)) return null;
  const seen = new Set<string>();
  for (const o of doc.obs) {
    if (!isObj(o) || typeof o.code !== "string") return null;
    const k = JSON.stringify([o.code, o.t ?? doc.at, o.s ?? null]);
    if (seen.has(k)) return null;
    seen.add(k);
  }
  const { sig: _sig, ...bare } = doc;
  // A staff entry names who typed it (V0.2: the signed record's e.by, db/ingest.ts); here that is the record's signer.
  return { ...bare, sig: { rec: { e: { by } } } };
}

export interface RecordInboxDeps {
  api: Pick<HealthApi, "me" | "results" | "took">;
  keys: Pick<KeyStore, "registeredPk" | "secret" | "addDrop">;
  ingest: Ingest;
}

export function recordInbox(deps: RecordInboxDeps): Inbox {
  let state: InboxState = { phase: "idle", index: 0, total: 0 };
  const subs = new Set<(s: InboxState) => void>();
  const emit = (phase: Phase, index = state.index, total = state.total) => {
    state = { phase, index, total };
    for (const fn of subs) fn(state);
  };
  /** Results dropped in this visit, so a bad one is not tried at every poll. */
  const dropped = new Set<string>();
  let running: Promise<PollResult> | null = null;

  const run = async (): Promise<PollResult> => {
    const out: PollResult = { status: "done", saved: 0, seen: 0, dropped: 0 };
    const me = deps.api.me;
    const pk = await deps.keys.registeredPk();
    const sk = pk ? await deps.keys.secret() : null;
    if (!me || !pk || !sk) return { ...out, status: "nokey" };
    const uid = await uidOf(me);
    const waiting: HealthResult[] = deps.api.results().filter((r) => !r.received && !dropped.has(r.id));
    const total = waiting.length;
    if (!total) return out;
    emit("fetching", 0, total);
    const drop = async (r: HealthResult) => {
      dropped.add(r.id);
      out.dropped++;
      await deps.keys.addDrop(pk);
    };
    for (const [i, r] of waiting.entries()) {
      emit("opening", i + 1, total);
      let plain: Uint8Array | null = null;
      try {
        const bytes = unb64url(r.ct);
        if (bytes.length <= MAX_CT) plain = await hpkeOpen(sk, bytes.subarray(0, 32), bytes.subarray(32), { info: INFO });
      } catch {
        plain = null;
      }
      emit("verifying", i + 1, total);
      const doc = plain ? resultDoc(plain, uid, r.by) : null;
      if (!plain || !doc) {
        await drop(r);
        continue;
      }
      emit("saving", i + 1, total);
      let got: "saved" | "seen";
      try {
        got = await deps.ingest(doc, plain);
      } catch (e) {
        if ((e as { code?: string })?.code === "bad_result") {
          await drop(r);
          continue;
        }
        return { ...out, status: "error", code: "ingest" };
      }
      if (got === "saved") out.saved++;
      else out.seen++;
      try {
        await deps.api.took(r.id);
      } catch {
        // Kept in the database already: the next poll finds it seen and notes it again.
      }
      // Whether the note was kept or not, it is not opened again in this visit.
      dropped.add(r.id);
    }
    return out;
  };

  return {
    state: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    pollOnce() {
      running ??= run().finally(() => {
        running = null;
        if (state.phase !== "idle") emit("done");
      });
      return running;
    },
  };
}
