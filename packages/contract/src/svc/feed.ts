// The city's feed service as an app and the host's provider both see it (packages/host/src/plugins/feed.ts
// provides it; packages/host/SERVICES.md says what it is for): its calls, their inputs and outputs.

import { service } from "@pol/zu";

export const description = service({
  $type: "svc",
  v: 1,
  name: "feed",
  doc: "Serves a podcast's RSS feed, built from its pod/show and pod/episode records, at a public URL.",
  calls: {
    url: {
      doc: "Where the feed of a show is.",
      args: { type: "map", req: ["show"], fields: { show: { type: "string", doc: "The show: <did>~<slug>, as episodes name it." } } },
      ret: {
        type: "map",
        req: ["path", "url"],
        fields: {
          path: { type: "string", doc: "The feed's path on this host." },
          url: { type: "string", doc: "The feed's full URL when the host knows its public origin; otherwise the path." },
        },
      },
    },
  },
});
