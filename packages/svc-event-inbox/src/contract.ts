import { type Args, service } from "@pol/zu";

const string = { type: "string" } as const;
const integer = { type: "integer" } as const;
const flag = { type: "boolean" } as const;
const details = {
  type: "map",
  req: ["start", "tz", "place", "state"],
  fields: {
    start: integer,
    end: integer,
    tz: string,
    place: string,
    state: string,
    tint: string,
    motif: string,
    cover: string,
    coverType: string,
    image: string,
    allDay: flag,
  },
} as const;
const fields = { id: string, kind: string, title: string, size: integer, name: string, mime: string, text: string, url: string };
const event = { type: "string", doc: "Canonical event reference (host~key)." } as const;

export const description = service({
  $type: "svc",
  v: 1,
  name: "eventinbox",
  doc: "Private review of guest submissions for public events.",
  calls: {
    resolve: {
      anon: true,
      doc: "Resolve a public event accepting guest submissions. Set details to true for a public event preview.",
      args: { type: "map", req: ["slug"], fields: { slug: string, details: flag } },
      ret: { type: "map", req: ["event", "title"], fields: { event, title: string, details } },
    },
    submit: {
      anon: true,
      doc: "Send one item or a sequential file chunk up to 4 MiB. Repeat the same event, random 32-hex ID and metadata for each chunk.",
      args: {
        type: "map",
        req: ["event", "id", "kind", "title", "size", "offset"],
        fields: { ...fields, event, offset: integer, bytes: { type: "bytes" }, w: integer, h: integer, dur: integer, pages: integer },
      },
      ret: { type: "map", req: ["id", "next"], fields: { id: string, next: integer } },
    },
    list: {
      doc: "List complete submissions awaiting the event host or a city coordinator.",
      args: { type: "map", req: ["event"], fields: { event, limit: integer, cursor: string } },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          nextCursor: string,
          items: { type: "list", items: { type: "map", req: ["id", "kind", "title", "size", "at"], fields: { ...fields, at: integer } } },
        },
      },
    },
    read: {
      doc: "Read a chunk of a pending submission for review.",
      args: { type: "map", req: ["event", "id", "offset"], fields: { event, id: string, offset: integer } },
      ret: { type: "map", req: ["bytes"], fields: { bytes: { type: "bytes" } } },
    },
    review: {
      doc: "Publish this submission to its event in Archive or discard it.",
      args: { type: "map", req: ["event", "id", "approve"], fields: { event, id: string, approve: { type: "boolean" } } },
      ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
    },
  },
});
export type Submit = Args<typeof description, "submit">;
