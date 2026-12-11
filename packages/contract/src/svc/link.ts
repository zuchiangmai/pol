import { service } from "@pol/zu";

export const description = service({
  $type: "svc",
  v: 1,
  name: "link",
  doc: "Gives a link's card: its title, description, site name and picture, as the page states them.",
  calls: {
    card: {
      doc: "Fetches the page at a URL and reads its card, optionally caching its readable text and pictures as blobs.",
      args: {
        type: "map",
        req: ["url"],
        fields: {
          url: { type: "string", doc: "An http or https URL, at most 2000 characters." },
          cache: { type: "boolean", doc: "Also extract and store full readable content and pictures as blobs on the host." },
        },
      },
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
          author: { type: "string", doc: "The author or handle stated by the page or post, when present." },
          text: { type: "string", doc: "Inline preview text of the extracted article or post, up to 20000 characters." },
          cache: {
            type: "map",
            req: ["ref", "mime", "size", "chars"],
            fields: {
              ref: { type: "link", doc: "The CID of the cached JSON content snapshot, a blob the host holds." },
              mime: { type: "string", doc: "application/json." },
              size: { type: "integer", doc: "In bytes." },
              chars: { type: "integer", doc: "Character length of the cached full text." },
            },
          },
          pictures: {
            type: "list",
            items: {
              type: "map",
              req: ["ref", "mime", "size", "width", "height"],
              fields: {
                ref: { type: "link", doc: "The CID of the cached picture, a blob the host holds." },
                mime: { type: "string", doc: "image/jpeg, image/png, image/webp or image/gif." },
                size: { type: "integer", doc: "In bytes." },
                width: { type: "integer" },
                height: { type: "integer" },
                alt: { type: "string" },
              },
            },
          },
        },
      },
      errs: {
        blocked: "The URL's host is not on the public internet.",
        unreachable: "The page could not be fetched: no answer, an error, or too slow.",
      },
    },
  },
});
