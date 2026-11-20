// What 健康服务台 hands to the view that came with pol (V0.2's desk). The desk
// itself is the health backend's, as in V0.2 (protocol 4): who is staff, the
// test room's devices and rooms, the sessions, the results waiting to be
// claimed. The view talks to it; the compartment has no network. What it
// takes from here:
// - the staff member's signatures (signed envelopes, @pol/app-kit/envelope):
//   each health/desk request, and the health/result statement inside a result
//   they enter, signed as them on the spot and never written;
// - kept on this device only (ctx.data), as V0.2 kept them only on the staff's
//   device: desk/note (a staff's own name for a person) and desk/recent (the
//   codes read in the last 24 hours).
// The compartment has no clock of its own; time is ctx.clock's.

import { type AppContext, local, notYet, type PAGE_SERVICES, s } from "@pol/app-kit";
import { signEnvelope } from "@pol/app-kit/envelope";
import { type DeskSeen, type HealthDeskApi, NOTE_MAX, RECENT_MAX, RECENT_MS } from "@pol/app-kit/views/health-desk";
import { sha256, toHex, utf8 } from "@pol/zu";
import { decodeIdentity } from "./code.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "keys">;

/** The types the desk signs for the backend (index.ts grants them; neither is sensitive, so no dialog). */
export const SIGNED = ["health/desk", "health/result"] as const;

export const Notes = local("desk/note", s.object({ uid: s.text(64), text: s.text(NOTE_MAX) }));
const SeenValue = s.object({ uid: s.text(64), qr: s.text(200), at: s.int() });
export const Recent = local("desk/recent", s.object({ list: s.array(SeenValue, RECENT_MAX) }));
const RECENT_KEY = "recent";

const noteKey = (uid: string): string => toHex(sha256(utf8(`health-desk-note\u0000${uid}`))).slice(0, 32);

export function deskOf(ctx: Ctx): HealthDeskApi {
  const listeners = new Set<() => void>();
  let notes = new Map<string, string>();
  let seen: DeskSeen[] = [];

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /** The codes read lately that still hold: in the last 24 hours, and whose UID is what the code says. */
  const fresh = (list: readonly DeskSeen[]): DeskSeen[] => {
    const now = ctx.clock.now();
    return list
      .filter((x) => x.at <= now + 60_000 && now - x.at < RECENT_MS && decodeIdentity(x.qr)?.uid === x.uid)
      .slice()
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_MAX);
  };

  const read = async (): Promise<void> => {
    const [kept, recent] = await Promise.all([Notes.list(ctx.data), Recent.list(ctx.data)]);
    notes = new Map(kept.filter((n) => noteKey(n.value.uid) === n.key).map((n) => [n.value.uid, n.value.text]));
    seen = fresh(recent.find((r) => r.key === RECENT_KEY)?.value.list ?? []);
    say();
  };
  // Changes wait for the first reading, so it does not overwrite what they wrote.
  const ready = read().catch(() => undefined);

  const writeSeen = async (list: DeskSeen[]): Promise<void> => {
    const keep = list
      .slice()
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_MAX);
    if (keep.length === 0) await ctx.data.remove(Recent.type, RECENT_KEY);
    else await Recent.put(ctx.data, RECENT_KEY, { list: keep.map((x) => ({ uid: x.uid, qr: x.qr, at: x.at })) });
    seen = keep;
    say();
  };

  return {
    get me() {
      return ctx.city.now().me;
    },
    async detach(type, body) {
      if (!(SIGNED as readonly string[]).includes(type)) throw new Error(`the desk does not sign ${type}`);
      const me = ctx.city.now().me;
      if (!me) throw notYet("the staff member has no identity on this device yet");
      return signEnvelope((input, b) => ctx.keys.sign(input, b), me, type, ctx.clock.now(), body);
    },
    note: (uid) => notes.get(uid) ?? "",
    async setNote(uid, text) {
      await ready;
      const clean = [...text.trim()].slice(0, NOTE_MAX).join("");
      const key = noteKey(uid);
      if (clean === "") {
        await ctx.data.remove(Notes.type, key);
        notes.delete(uid);
      } else {
        await Notes.put(ctx.data, key, { uid, text: clean });
        notes.set(uid, clean);
      }
      say();
    },
    recent: () => fresh(seen),
    async addRecent(qr) {
      await ready;
      const id = decodeIdentity(qr);
      if (!id) return;
      await writeSeen([{ uid: id.uid, qr, at: ctx.clock.now() }, ...fresh(seen).filter((x) => x.uid !== id.uid)]);
    },
    async dropRecent(uid) {
      await ready;
      await writeSeen(fresh(seen).filter((x) => x.uid !== uid));
    },
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
