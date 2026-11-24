// The city's geo service as an app and the host's provider both see it (packages/host/src/plugins/geo.ts
// provides it; packages/host/SERVICES.md says what it is for): its calls, their inputs and outputs.

import { service } from "@pol/zu";

export const description = service({
  $type: "svc",
  v: 1,
  name: "geo",
  doc: "Finds places by name, for a place one is typing.",
  calls: {
    find: {
      doc: "The places whose names match a query, best first.",
      args: {
        type: "map",
        req: ["q"],
        fields: {
          q: { type: "string", doc: "2 to 100 characters." },
          lang: { type: "string", doc: "The language of the names: en, de or fr; otherwise each place's own." },
        },
      },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          items: {
            type: "list",
            items: {
              type: "map",
              req: ["label", "place"],
              fields: {
                label: { type: "string", doc: "The place's own name, short." },
                place: { type: "string", doc: "The name with its street, district, city, region and country." },
              },
            },
          },
        },
      },
    },
  },
});
