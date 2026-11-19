// Social Layer's record types. All are written to the city; anyone can sign
// any of them, so each is honoured only from someone who holds the office now
// (layer.ts reads them).
//
//   sola/bind     key "bind", by a coordinator: the group the city sends to; `on: false` is disconnected
//   sola/pick     key: the event's ref, by its host or a reviewer: whether it is sent, its venue and kind
//   sola/rule     key "rule", by a reviewer: which events go out, places matched to venues, the default kind
//   sola/follow   key: the group's id, by a reviewer: the city follows the group to take its events in
//   sola/skip     key: an event's id on Social Layer, by a reviewer or by the city (the upgrade signs one for each
//                 event V0.2's reviewers deleted or skipped): not taken in; `series`, the rest of its series neither
//   sola/auto     key: the group's id, by a reviewer: the group's events are taken in by the city's host,
//                 signed by the city; `key` is the city's DID (V0.2 wrote its server key's id there)
//   sola/account  key: an account's id on Social Layer, by a reviewer: the resident it is
//
//   sola/sent     key: the event's ref, by the curator or coordinator whose
//                 device sent it (layer.ts): where the event stands on
//                 Social Layer, its id there, and a mark of what was sent.
//                 Sending runs on those devices, not on the host, so the
//                 sender records it; the newest by someone in office (or by
//                 the city) counts.
//
// One more is signed by the city's host as the city, when it runs the
// automatic intake (packages/host sola-intake.ts); the app only reads it:
//
//   sola/host     key "host": whether the city's login is broken, and how the
//                 automatic intake last ran (auto.key is the city's DID)
//
// The events the intake takes in are ev/event records by the city, at key
// `sola-<Social Layer id>`, with `src.gid` naming the group; they are on the
// calendar while the group's grant holds (app-kit kinds/events.ts takenInNow).

import { record, s } from "@pol/app-kit";

const Group = { name: s.optional(s.string(200)), nickname: s.optional(s.string(200)) };
const Account = s.object({ id: s.string(80), name: s.string(200) });

// V0.2 named the group as an object and disconnected with `group: null`; pol's first version wrote the group's id
// and `on`. The id and `on` stay; the names, the account and the host's address come along when there are any.
export const Binds = record(
  "sola/bind",
  s.object({ group: s.string(200), on: s.boolean(), ...Group, account: s.optional(Account), via: s.optional(s.string(500)) }),
);
export const Picks = record("sola/pick", s.object({ send: s.boolean(), venue: s.optional(s.string(80)), kind: s.optional(s.string(40)) }));
export const Rules = record(
  "sola/rule",
  s.object({
    policy: s.oneOf("auto", "pick", "off"),
    kind: s.string(40),
    // V0.2 kept these as two maps; a record holds a list.
    venues: s.array(s.object({ place: s.string(200), id: s.string(80), name: s.string(200) }), 200),
  }),
);
export const Follows = record("sola/follow", s.object({ ...Group, on: s.boolean(), tags: s.optional(s.array(s.string(60), 8)) }));
export const Skips = record("sola/skip", s.object({ series: s.optional(s.string(80)) }));
export const Autos = record(
  "sola/auto",
  s.object({
    ...Group,
    on: s.boolean(),
    key: s.optional(s.string(512)),
    since: s.optional(s.string(10)),
    weekly: s.optional(s.boolean()),
    tags: s.optional(s.array(s.string(60), 8)),
    host: s.optional(s.string(200)),
  }),
);
export const Accounts = record("sola/account", s.object({ from: s.string(40), who: s.string(512), on: s.boolean() }));

const SendState = s.oneOf("sent", "queued", "pending", "unlisted", "cancelled", "failed");
export const Sent = record(
  "sola/sent",
  s.object({
    state: SendState,
    id: s.optional(s.string(80)),
    url: s.optional(s.string(500)),
    at: s.optional(s.int()),
    why: s.optional(s.string(400)),
    said: s.optional(s.string(400)),
    due: s.optional(s.int()),
    /** A mark of what was sent (layer.ts markOf): it is sent again when the event no longer matches. */
    mark: s.optional(s.string(40)),
  }),
);
export const HostState = record(
  "sola/host",
  s.object({
    broken: s.boolean(),
    account: s.optional(Account),
    host: s.optional(s.string(200)),
    auto: s.optional(
      s.object({
        key: s.string(512),
        at: s.optional(s.int()),
        ok: s.optional(s.boolean()),
        said: s.optional(s.string(400)),
        next: s.optional(s.int()),
      }),
    ),
  }),
);

/** The types the app signs. */
export const SIGNS = [
  "sola/bind",
  "sola/pick",
  "sola/rule",
  "sola/follow",
  "sola/skip",
  "sola/auto",
  "sola/account",
  "sola/sent",
  "ev/event",
] as const;
