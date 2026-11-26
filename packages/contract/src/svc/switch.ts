// Which of the city's host services coordinators switch on and off (zumind 0182), as 大使馆 and the host's provider
// (packages/svc-switch) both see it: the rows the machine's operator hands the city, each with its state, and the
// call that turns one on or off. A coordinator's choice is a record the city signs (SWITCH_TYPE, key: the row's id,
// body { on, by }); the host follows the latest one, and the layer's default when there is none.

import { type FieldShape, service } from "@pol/zu";

/** The record of a coordinator's choice: signed by the city, to the city, at the row's id. */
export const SWITCH_TYPE = "pol/svc";

const ROWS = {
  type: "map",
  req: ["rows"],
  fields: {
    rows: {
      type: "list",
      doc: "The rows the operator hands the city to switch, in the layer's order.",
      items: {
        type: "map",
        req: ["id", "on"],
        fields: {
          id: { type: "string", doc: "The row's id, such as social or ai." },
          on: { type: "boolean", doc: "Whether the row is on now." },
          by: { type: "string", doc: "The coordinator whose choice it follows; none while it follows the layer's default." },
          at: { type: "integer", doc: "When that choice was signed, in milliseconds." },
        },
      },
    },
  },
} as const satisfies FieldShape;

export const description = service({
  $type: "svc",
  v: 1,
  name: "switch",
  doc: "The host services the city may turn on and off, and the switch. For coordinators.",
  calls: {
    list: { doc: "The rows the city may switch, each with its state.", ret: ROWS },
    set: {
      doc: "Turns one row on or off: the city signs the choice, and the host follows it without a restart.",
      args: { type: "map", req: ["id", "on"], fields: { id: { type: "string" }, on: { type: "boolean" } } },
      ret: ROWS,
      errs: {
        fixed: "The machine's operator decides this row; the city does not switch it.",
        unready:
          "Turned on, the row did not start on this machine (shot with no browser, say); it is off again and the choice is not signed. The text says why; the operator sets up the machine.",
      },
    },
  },
});
