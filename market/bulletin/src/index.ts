// 布告栏: the city's notices. A notice is a notice/post record written to the
// city by a coordinator; taking one down removes the record. Anyone can sign
// such a record, so the board shows only those signed by someone who holds
// the office now: the office is judged where the notice is read.
//
// Canonical reference app built with `defineApp`: pure projection unit, pure
// synchronous `derive`, and write-only coordinator actions.

import { defineApp, newKey } from "@pol/app-kit";
import { computeBoard, EMPTY_BOARD, textOf } from "./board.ts";
import { type BulletinModel, NOTICE_MAX } from "./model.ts";
import { Notices } from "./records.ts";
import { types } from "./types.ts";
import { bulletinUnit } from "./units.ts";

export { types };

export const { name, inject, grants, apply } = defineApp({
  name: "bulletin",
  types,
  grants: { keys: { types: ["notice/post"] } },
  units: (reg, city) => ({
    slice: reg(bulletinUnit(city, Notices)),
  }),
  sources: {
    board: {
      initial: EMPTY_BOARD,
      derive: ({ slice }, env) => computeBoard(slice, env),
    },
  },
  actions: (ctx, { slices, city }): Omit<BulletinModel, "sources"> => {
    const isCoordinator = (): boolean => {
      const view = city();
      return view.me !== undefined && view.holders.coordinator.includes(view.me);
    };
    return {
      async post(text) {
        const trimmed = text.trim();
        if (trimmed === "" || [...trimmed].length > NOTICE_MAX) return false;
        if (!isCoordinator()) throw new Error("仅协调者可张贴告示");
        await Notices.put(ctx.store, { key: newKey(ctx.clock.now(), trimmed), to: ctx.city.now().did, body: { text: trimmed } });
        return true;
      },
      async takeDown(id) {
        const view = city();
        const coordinators = new Set(view.holders.coordinator);
        const found = slices().slice.notices.find(
          (n) => n.archived !== true && coordinators.has(n.by) && textOf(n.body) !== "" && `${n.by}~${n.key}` === id,
        );
        if (!found) return false;
        if (!isCoordinator()) throw new Error("仅协调者可张贴告示");
        await Notices.remove(ctx.store, { key: found.key, to: ctx.city.now().did });
        return true;
      },
    };
  },
});
