// 健康服务台's model (model.ts): what the desk takes from the app.
// - The staff member's signatures (signed envelopes, @pol/app-kit/envelope):
//   each health/desk request to the backend, and the health/result statement
//   inside a result they enter, signed as them on the spot and never written.
// - Kept on this device only (ctx.data), as V0.2 kept them only on the staff's
//   device: desk/note (a staff's own name for a person) and desk/recent (the
//   codes read in the last 24 hours).
// The compartment has no clock of its own; time is ctx.clock's. Changes are
// made one at a time, each after the device's copy has been read, so the
// first reading does not undo what they wrote.

import { type AppContext, cell, local, notYet, s } from "@pol/app-kit";
import { signEnvelope } from "@pol/app-kit/envelope";
import { sha256, toHex, utf8 } from "@pol/zu";
import { decodeIdentity } from "./code.ts";
import { type DeskSeen, type HealthDeskModel, NOTE_MAX, RECENT_MAX, RECENT_MS } from "./model.ts";

type Ctx = AppContext<"city" | "clock" | "data" | "keys">;

/** The types the desk signs for the backend (index.ts grants them; neither is sensitive, so no dialog). */
export const SIGNED = ["health/desk", "health/result"] as const;

export const Notes = local("desk/note", s.object({ uid: s.text(64), text: s.text(NOTE_MAX) }));
const SeenValue = s.object({ uid: s.text(64), qr: s.text(200), at: s.int() });
export const Recent = local("desk/recent", s.object({ list: s.array(SeenValue, RECENT_MAX) }));
const RECENT_KEY = "recent";

const noteKey = (uid: string): string => toHex(sha256(utf8(`health-desk-note\u0000${uid}`))).slice(0, 32);

export function deskOf(ctx: Ctx): HealthDeskModel {
  const notes = cell<Readonly<Record<string, string>>>({});
  const recent = cell<readonly DeskSeen[]>([]);

  /** The codes read lately that still hold: in the last 24 hours, and whose UID is what the code says; newest first. */
  const fresh = (list: readonly DeskSeen[]): DeskSeen[] => {
    const now = ctx.clock.now();
    return list
      .filter((x) => x.at <= now + 60_000 && now - x.at < RECENT_MS && decodeIdentity(x.qr)?.uid === x.uid)
      .slice()
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_MAX);
  };

  // One change at a time, each after the device's copy has been read.
  let queue: Promise<unknown> = (async () => {
    const [kept, seen] = await Promise.all([Notes.list(ctx.data), Recent.list(ctx.data)]);
    notes.set(Object.fromEntries(kept.filter((n) => noteKey(n.value.uid) === n.key).map((n) => [n.value.uid, n.value.text])));
    recent.set(fresh(seen.find((r) => r.key === RECENT_KEY)?.value.list ?? []));
  })().catch(() => undefined);
  const turn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  const writeSeen = async (list: readonly DeskSeen[]): Promise<void> => {
    const keep = fresh(list);
    if (keep.length === 0) await ctx.data.remove(Recent.type, RECENT_KEY);
    else await Recent.put(ctx.data, RECENT_KEY, { list: keep.map((x) => ({ uid: x.uid, qr: x.qr, at: x.at })) });
    recent.set(keep);
  };

  return {
    sources: { notes, recent },
    async sign(type, body) {
      if (!(SIGNED as readonly string[]).includes(type)) throw new Error(`the desk does not sign ${type}`);
      const me = ctx.city.now().me;
      if (!me) throw notYet("the staff member has no identity on this device yet");
      return signEnvelope((input, b) => ctx.keys.sign(input, b), me, type, ctx.clock.now(), body);
    },
    setNote: (uid, text) =>
      turn(async () => {
        const clean = [...text.trim()].slice(0, NOTE_MAX).join("");
        const key = noteKey(uid);
        const { [uid]: was, ...rest } = notes.getSnapshot();
        if (clean === "") {
          await ctx.data.remove(Notes.type, key);
          if (was !== undefined) notes.set(rest);
        } else {
          await Notes.put(ctx.data, key, { uid, text: clean });
          if (was !== clean) notes.set({ ...rest, [uid]: clean });
        }
      }),
    addRecent: (qr) =>
      turn(async () => {
        const id = decodeIdentity(qr);
        if (!id) return;
        await writeSeen([{ uid: id.uid, qr, at: ctx.clock.now() }, ...recent.getSnapshot().filter((x) => x.uid !== id.uid)]);
      }),
    dropRecent: (uid) => turn(() => writeSeen(recent.getSnapshot().filter((x) => x.uid !== uid))),
  };
}
