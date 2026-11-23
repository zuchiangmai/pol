// The city's shot service as an app and the host's provider both see it (packages/host/src/plugins/shot.ts
// provides it; packages/host/SERVICES.md says what it is for): its calls, their inputs and outputs.

import { service } from "@pol/zu";

export const description = service({
  $type: "svc",
  v: 1,
  name: "shot",
  doc: "Takes a picture of the page at a link, for its card; the picture is a blob the host holds.",
  calls: {
    start: {
      doc: "Starts taking a picture of the page at a URL on the public internet.",
      args: {
        type: "map",
        req: ["url"],
        fields: {
          url: { type: "string", doc: "An http or https URL, at most 2000 characters." },
          width: { type: "integer", doc: "The viewport's width in CSS pixels; default: the host's." },
          height: { type: "integer", doc: "The viewport's height in CSS pixels; default: the host's." },
          full: { type: "boolean", doc: "The whole page, down to the host's limit, instead of the viewport." },
        },
      },
      ret: { type: "map", req: ["job"], fields: { job: { type: "string", doc: "Stands for this piece of work in get." } } },
      errs: {
        blocked: "The URL's host is not on the public internet, or its port is not 80 or 443.",
        unreachable: "The URL's host name does not resolve.",
      },
    },
    get: {
      doc: "Asks how far a picture has come; its CID once it is done. Only the one who started it may ask.",
      args: { type: "map", req: ["job"], fields: { job: { type: "string" } } },
      ret: {
        type: "map",
        req: ["done"],
        fields: {
          done: { type: "boolean" },
          err: { type: "string", doc: "Why it failed, in a word: blocked, unreachable, slow, big or broken; then done is true." },
          failed: { type: "string", doc: "Why it failed, in a sentence." },
          ref: { type: "link", doc: "The CID of the picture, a blob the host holds." },
          mime: { type: "string", doc: "image/jpeg, image/png or image/webp." },
          size: { type: "integer", doc: "The picture's size in bytes, for a blob reference." },
          width: { type: "integer" },
          height: { type: "integer" },
          url: { type: "string", doc: "Where the page was, after redirects." },
          at: { type: "integer", doc: "When the picture was taken, in milliseconds." },
        },
      },
      errs: { gone: "The host knows no such piece of work." },
    },
  },
});
