import { cell } from "@pol/app-kit";
import { hookOf, standardKit } from "@pol/ui/testing";
import { liveStore } from "../../src/client/store.ts";
import { roomFrom } from "../../src/live.ts";
import type { Live, LiveEvent, Room } from "../../src/model.ts";
import * as data from "./data.ts";

const AFTER_END = 2 * 3_600_000;

/** What 现场's model holds for `shape`. */
export function liveOf(shape: data.Shape = {}): Live {
  const me = shape.me ?? (shape.newcomer ? data.FAY : data.ME);
  const read = shape.read ?? true;
  const ai = shape.ai ?? true;
  const events = data.worldOf(shape);
  const heard = (e: LiveEvent): Room["heard"] =>
    !ai || e.state === "cancelled" || data.NOW > e.end + AFTER_END ? "off" : (shape.heard ?? "idle");
  const rooms = new Map(
    [...events.values()].map((e) => {
      const h = heard(e);
      return [
        e.id,
        roomFrom(
          e,
          data.thoughtsOf(e, shape),
          data.viewOf(e, shape),
          me,
          h,
          h === "idle" ? (shape.pending ?? 0) : 0,
          data.reportOf(e, shape),
        ),
      ];
    }),
  );
  return {
    read,
    settled: read,
    syncing: shape.syncing ?? false,
    me,
    city: { id: data.CITY.id, name: data.CITY.name, resident: shape.resident ?? true, manage: shape.coordinator ?? false },
    ai,
    anon: shape.anon ?? true,
    events,
    rooms,
  };
}

/** The standard kit, as the page is given it in 测试城. */
export const kit = () =>
  standardKit({
    useApps: hookOf([{ id: "l", name: "live", title: "现场", publisher: "pol", enabled: true }]),
    useName: ((did: string) => data.nameOf(did)) as ReturnType<typeof standardKit>["useName"],
  });

/** The plugin's face over `live` at `now`: made-up actions that say what they were asked. */
export function faceOf(live: Live, asked: unknown[][] = [], now = data.NOW) {
  const store = liveStore().create();
  const note =
    (name: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return answer;
    };
  return {
    useLive: hookOf(cell(live)),
    useNow: hookOf(cell(now)),
    useStore: hookOf(store),
    actions: store.actions,
    say: note("say"),
    like: note("like"),
    hide: note("hide"),
    restore: note("restore"),
    mark: note("mark"),
    unmark: note("unmark"),
    seed: note("seed"),
    seal: note("seal"),
    draftAbout: note("draftAbout", ""),
    backTo: (fallback: string) => fallback,
    follow: (id: string) => {
      asked.push(["follow", id]);
      return () => void asked.push(["unfollow", id]);
    },
  };
}
