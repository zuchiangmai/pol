import { record, s } from "@pol/app-kit";

const Group = { name: s.optional(s.string(200)), nickname: s.optional(s.string(200)) };
const Account = s.object({ id: s.string(80), name: s.string(200) });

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
