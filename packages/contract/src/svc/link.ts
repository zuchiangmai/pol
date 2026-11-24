// The city's link service as an app and the host's provider both see it (packages/host/src/plugins/link.ts
// provides it; packages/host/SERVICES.md says what it is for): its calls, their inputs and outputs.

import { service } from "@pol/zu";

export const description = service({
  $type: "svc",
  v: 1,
  name: "link",
  doc: "Gives a link's card: its title, description, site name and picture, as the page states them.",
  calls: {
    card: {
      doc: "Fetches the page at a URL and reads its card.",
      args: { type: "map", req: ["url"], fields: { url: { type: "string", doc: "An http or https URL, at most 2000 characters." } } },
      ret: {
        type: "map",
        req: ["url", "kind", "title", "desc", "site", "image"],
        fields: {
          url: { type: "string", doc: "Where the page was found, after redirects." },
          kind: { type: "string", doc: "page, image (the URL is a picture itself) or other." },
          title: { type: "string" },
          desc: { type: "string" },
          site: { type: "string" },
          image: { type: "string", doc: "The picture's absolute http(s) URL; empty when there is none." },
        },
      },
      errs: {
        blocked: "The URL's host is not on the public internet.",
        unreachable: "The page could not be fetched: no answer, an error, or too slow.",
      },
    },
  },
});
