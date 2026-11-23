// The city's art service as an app and the host's provider both see it (packages/host/src/plugins/art.ts
// provides it; packages/host/SERVICES.md says what it is for): its calls, their inputs and outputs.

import { service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

export const description = service({
  $type: "svc",
  v: 1,
  name: "art",
  doc: "Draws pictures from a sentence that says what to draw.",
  calls: {
    start: {
      doc: "Starts drawing a round of pictures from one prompt.",
      args: {
        type: "map",
        req: ["prompt"],
        fields: {
          prompt: { type: "string", doc: "What to draw, in any language." },
          n: { type: "integer", doc: "How many pictures, from 1 to the host's most (4 by default); default 1." },
          aspect: { type: "string", doc: "The picture's shape: 1:1 (default), 4:3, 3:4, 3:2, 2:3, 16:9 or 9:16." },
        },
      },
      ret: { type: "map", req: ["job"], fields: { job: { type: "string", doc: "Stands for this round in get." } } },
    },
    get: {
      doc: "Asks how far a round has come, with the pictures drawn so far. Only the one who started it may ask.",
      args: { type: "map", req: ["job"], fields: { job: { type: "string" } } },
      ret: {
        type: "map",
        req: ["done", "drawn", "pictures"],
        fields: {
          done: { type: "boolean" },
          drawn: { type: "integer", doc: "How many pictures are drawn so far." },
          failed: { type: "string", doc: "Why the round stopped; the pictures drawn before it are still given." },
          pictures: {
            type: "list",
            items: {
              type: "map",
              req: ["ref", "mime", "size"],
              fields: {
                ref: { type: "link", doc: "The CID of the picture, a blob the host holds for a day unless a record refers to it." },
                mime: { type: "string", doc: "image/png, image/jpeg or image/webp." },
                size: { type: "integer", doc: "In bytes." },
              },
            },
          },
          model: { type: "string", doc: "The model that drew them." },
          at: { type: "integer", doc: "When the round ended, in milliseconds." },
        },
      },
      errs: { gone: "The host knows no such round." },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
});
