import { type FieldShape, service } from "@pol/zu";

const ACCOUNT = {
  type: "map",
  req: ["id", "name"],
  fields: {
    id: { type: "string" },
    name: { type: "string" },
    address: { type: "string", doc: "The city's dedicated Ethereum address on Social Layer, when wallet-managed." },
  },
} as const satisfies FieldShape;

const EVENT_OUT = {
  type: "map",
  req: ["id", "title", "about", "start", "tz", "place", "url", "image"],
  fields: {
    id: { type: "string" },
    title: { type: "string" },
    about: { type: "string" },
    start: { type: "integer", doc: "Milliseconds since 1970." },
    end: { type: "integer" },
    tz: { type: "string" },
    place: { type: "string" },
    venueId: { type: "string", doc: "The Social Layer venue id, when the event uses a group venue." },
    url: { type: "string", doc: "The event's page on Social Layer." },
    image: { type: "string" },
    status: { type: "string" },
  },
} as const satisfies FieldShape;

const REFUSED = { refused: "Social Layer did not take the request; text says why." };

export const description = service({
  $type: "svc",
  v: 1,
  name: "sola",
  doc: "The city's account on Social Layer: sign in, send the city's events to a group, read a group's events.",
  calls: {
    state: {
      doc: "Whether the city is signed in to Social Layer, and as whom.",
      ret: { type: "map", req: ["on", "broken"], fields: { on: { type: "boolean" }, broken: { type: "boolean" }, account: ACCOUNT } },
    },
    connect: {
      doc: "Creates or renews the city's dedicated Ethereum wallet account on Social Layer via SIWE. For coordinators.",
      args: { type: "map", fields: {} },
      ret: { type: "map", req: ["account"], fields: { account: ACCOUNT } },
      errs: REFUSED,
    },
    code: {
      doc: "Asks Social Layer to send a sign-in code to an email. For coordinators.",
      args: { type: "map", req: ["email"], fields: { email: { type: "string" } } },
      errs: REFUSED,
    },
    login: {
      doc: "Signs the city in with the email and the code it received. For coordinators.",
      args: { type: "map", req: ["email", "code"], fields: { email: { type: "string" }, code: { type: "string" } } },
      ret: { type: "map", req: ["account"], fields: { account: ACCOUNT } },
      errs: REFUSED,
    },
    logout: { doc: "Signs the city out; the host forgets the token. For coordinators." },
    push: {
      doc: "Sends an event to a group: a new one, or changes to the one with `id`. For coordinators and curators.",
      args: {
        type: "map",
        req: ["group", "event"],
        fields: {
          group: { type: "string", doc: "The Social Layer group's id." },
          id: { type: "string", doc: "The event on Social Layer, to change it." },
          event: {
            type: "map",
            req: ["title", "start"],
            fields: {
              title: { type: "string" },
              about: { type: "string" },
              start: { type: "integer", doc: "Milliseconds since 1970." },
              end: { type: "integer", doc: "Default: three hours after the start." },
              tz: { type: "string", doc: "An IANA time zone, such as Asia/Bangkok." },
              kind: { type: "string", doc: "One of Social Layer's kinds; default other." },
              url: { type: "string", doc: "The event's page in the city." },
              place: { type: "string", doc: "Location text used when no venue is set." },
              venue: { type: "string", doc: "A venue of the group, by its Social Layer id." },
              host: { type: "string", doc: "Display name of the event's host." },
              image: { type: "string", doc: "A cover already on https://datastore.sola.day/." },
            },
          },
        },
      },
      ret: {
        type: "map",
        req: ["id", "url", "status"],
        fields: {
          id: { type: "string" },
          url: { type: "string" },
          status: { type: "string", doc: "published, or pending a group's approval." },
        },
      },
      errs: REFUSED,
    },
    cancel: {
      doc: "Cancels an event on Social Layer; those who signed up are told. For coordinators and curators.",
      args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
      errs: REFUSED,
    },
    pull: {
      doc: "Reads a group's events: the coming ones, or those between two times.",
      args: {
        type: "map",
        req: ["group"],
        fields: { group: { type: "string" }, from: { type: "integer" }, to: { type: "integer" } },
      },
      ret: { type: "map", req: ["events"], fields: { events: { type: "list", items: EVENT_OUT } } },
      errs: REFUSED,
    },
  },
});
