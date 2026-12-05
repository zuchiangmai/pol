import { type FieldShape, service } from "@pol/zu";

/** The record type of a coordinator's grant: `{ to, service, meter, amount, until }`, signed by a coordinator, to the city. */
export const QUOTA_GRANT_TYPE = "pol/grant";

/** The record type the city signs when a coordinator changes a meter's limits or clears a person's count. */
export const QUOTA_LOG_TYPE = "pol/quota";

const METER = {
  type: "map",
  req: [
    "key",
    "service",
    "id",
    "label",
    "unit",
    "window",
    "perPerson",
    "basePerPerson",
    "overridden",
    "editable",
    "grantType",
    "cityUsed",
    "full",
  ],
  fields: {
    key: { type: "string", doc: "<service>.<id>" },
    service: { type: "string", doc: "The service's name, as zu-svc lists it." },
    id: { type: "string" },
    label: { type: "string", doc: "An English name, for the page to translate." },
    unit: { type: "string", doc: "tokens, seconds, images, posts, shots, calls, bytes or usd-micros; a service may count in another." },
    window: { type: "string", doc: "day (a UTC day), month (a UTC month) or total (never starts again)." },
    perPerson: { type: "integer", doc: "What one person may use in a window before grants." },
    perCity: { type: "integer", doc: "What the whole city may use in a window; absent when there is no limit." },
    basePerPerson: { type: "integer", doc: "perPerson as the code and the deploy layer give it." },
    basePerCity: { type: "integer" },
    overridden: { type: "boolean", doc: "A coordinator changed the limits." },
    editable: { type: "boolean", doc: "Coordinators may change the limits here." },
    grantType: { type: "string", doc: "The record type a grant of this meter is written as: pol/grant, or the service's own." },
    cityUsed: { type: "integer" },
    full: { type: "integer", doc: "People at their limit now." },
    monthMicros: { type: "integer", doc: "Micro-dollars spent this UTC month; absent when the service pays nothing outside." },
    resetsAt: { type: "integer", doc: "When the count starts again, in milliseconds; absent for a total." },
  },
} as const satisfies FieldShape;

const OVERVIEW = {
  type: "map",
  req: ["now", "meters", "grants", "monthMicros"],
  fields: {
    now: { type: "integer", doc: "The host's time, in milliseconds." },
    meters: { type: "list", items: METER, doc: "Every meter the city's services registered." },
    grants: { type: "integer", doc: "Grants active now." },
    monthMicros: { type: "integer", doc: "Micro-dollars all services spent this UTC month." },
  },
} as const satisfies FieldShape;

const GRANT = {
  type: "map",
  req: ["id", "type", "by", "key", "at", "to", "service", "meter", "amount", "until"],
  fields: {
    id: { type: "string", doc: "The CID of the record." },
    type: { type: "string" },
    by: { type: "string", doc: "The coordinator who signed it; only they can revoke it." },
    key: { type: "string" },
    at: { type: "integer" },
    to: { type: "string" },
    service: { type: "string" },
    meter: { type: "string" },
    amount: { type: "integer", doc: "In the meter's unit." },
    until: { type: "integer" },
  },
} as const satisfies FieldShape;

const PERSON = {
  type: "map",
  req: ["did", "resident", "meters", "grants"],
  fields: {
    did: { type: "string" },
    resident: { type: "boolean" },
    meters: {
      type: "list",
      items: {
        type: "map",
        req: ["key", "used", "limit", "granted", "full"],
        fields: {
          key: { type: "string" },
          used: { type: "integer" },
          limit: { type: "integer", doc: "The limit in force and active grants together." },
          granted: { type: "integer", doc: "What active grants add." },
          full: { type: "boolean" },
          monthMicros: { type: "integer" },
        },
      },
    },
    grants: { type: "list", items: GRANT, doc: "Grants to this person, active or ended in the last 30 days." },
  },
} as const satisfies FieldShape;

const PEOPLE = {
  type: "map",
  req: ["people"],
  fields: {
    people: {
      type: "list",
      doc: "Every resident, and everyone else with use, spending or grants this month; most spending first.",
      items: {
        type: "map",
        req: ["did", "resident", "full", "grants", "monthMicros"],
        fields: {
          did: { type: "string" },
          resident: { type: "boolean" },
          full: { type: "list", items: { type: "string" }, doc: "The keys of the meters they are at the limit of." },
          grants: { type: "integer" },
          monthMicros: { type: "integer" },
        },
      },
    },
  },
} as const satisfies FieldShape;

/** The coordinators' view of every quota of the city's services, and the changes they make to them. */
export const description = service({
  $type: "svc",
  v: 1,
  name: "quota",
  doc: "Every person's quota of every city service: what each meter allows, what was used and spent, and grants. For coordinators.",
  calls: {
    overview: { doc: "Every meter with its limits, the city's use, people at their limit, and spending this month.", ret: OVERVIEW },
    people: { doc: "Everyone with a count this month, and every resident.", ret: PEOPLE },
    person: {
      doc: "One person's count of every meter, and their active grants. Takes anyone's DID, a visitor's too.",
      args: { type: "map", req: ["did"], fields: { did: { type: "string" } } },
      ret: PERSON,
    },
    "set-limit": {
      doc: "Sets a meter's limits; a limit left out goes back to the code's. Takes effect at once; the city logs it.",
      args: {
        type: "map",
        req: ["meter"],
        fields: { meter: { type: "string" }, perPerson: { type: "integer" }, perCity: { type: "integer" } },
      },
      ret: OVERVIEW,
    },
    reset: {
      doc: "Clears one person's count of the current window, of one meter or of every meter the ledger counts; the city logs it.",
      args: { type: "map", req: ["did"], fields: { did: { type: "string" }, meter: { type: "string" } } },
      ret: PERSON,
    },
  },
});
