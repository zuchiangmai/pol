// The city's stt service as an app and the host's provider both see it (packages/host/src/plugins/stt.ts
// provides it; packages/host/SERVICES.md says what it is for): its calls, their inputs and outputs.

import { service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

export const description = service({
  $type: "svc",
  v: 1,
  name: "stt",
  doc: "Turns a recording of speech into text, with the time of each piece.",
  calls: {
    start: {
      doc: "Starts work on one recording: a blob the host holds, or a short one sent along.",
      args: {
        type: "map",
        fields: {
          ref: { type: "link", doc: "The CID of the recording, a blob the host holds." },
          audio: { type: "bytes", doc: "The recording itself, when it is not a blob; within the host's request limit." },
          mime: { type: "string", doc: "The recording's media type, such as audio/webm." },
          lang: { type: "string", doc: "The language spoken, such as zh; default: the city's languages." },
        },
      },
      ret: { type: "map", req: ["job"], fields: { job: { type: "string", doc: "Stands for this piece of work in get." } } },
      errs: { gone: "The host does not hold the recording." },
    },
    get: {
      doc: "Asks how far a piece of work has come; the text once it is done. Only the one who started it may ask.",
      args: { type: "map", req: ["job"], fields: { job: { type: "string" } } },
      ret: {
        type: "map",
        req: ["done"],
        fields: {
          done: { type: "boolean" },
          failed: { type: "string", doc: "Why the work failed; then done is true and there is no text." },
          text: { type: "string" },
          tokens: {
            type: "list",
            doc: "The pieces of the text, in order, with their times in milliseconds from the start.",
            items: {
              type: "map",
              req: ["text", "start", "end"],
              fields: {
                text: { type: "string" },
                start: { type: "integer" },
                end: { type: "integer" },
                speaker: { type: "string", doc: "Who speaks, as the provider tells speakers apart: 1, 2, …" },
              },
            },
          },
        },
      },
      errs: { gone: "The host knows no such piece of work." },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
});
