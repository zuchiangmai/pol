import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  assignable,
  defineCommands,
  personSlug,
  recordCodeMap,
  resolvePersonSlug,
  resolveRecordSlug,
  SITE_NAME,
  s,
  seatDid,
  shortCodeOfId,
  shortName,
} from "@pol/app-kit";
import type { WhoBoard, WhoGuest, WhoOld, WhoResident, WhoRole, WhoSeat, WhoSpace } from "./model.ts";

const FOREVER = 8.64e15;
const DAY_MS = 86_400_000;

export type WhoListKind = "all" | "residents" | "guests" | "seats" | "old";

export interface WhoResidentItem {
  readonly did: string;
  readonly slug: string;
  readonly name: string;
  readonly handle: string;
  readonly roles: readonly WhoRole[];
  readonly since?: number;
}

export interface WhoGuestItem {
  readonly did: string;
  readonly slug: string;
  readonly name: string;
  readonly handle: string;
  readonly garden: boolean;
  readonly services: readonly string[];
  readonly full: readonly string[];
  readonly monthMicros: number;
  readonly at?: number;
}

export interface WhoSeatClaimItem {
  readonly by: string;
  readonly at: number;
  readonly assigned?: string;
}

export interface WhoSeatItem {
  readonly cid: string;
  readonly code: string;
  readonly name: string;
  readonly by: string;
  readonly at: number;
  readonly until: number;
  readonly state: "open" | "claimed" | "expired";
  readonly claim?: WhoSeatClaimItem;
  readonly pending: boolean;
}

export interface WhoOldItem {
  readonly did: string;
  readonly slug: string;
  readonly name: string;
  readonly handle: string;
}

export interface WhoListOutput {
  readonly can: boolean;
  readonly closed: number;
  readonly me: string;
  readonly residents: readonly WhoResidentItem[];
  readonly guests: readonly WhoGuestItem[];
  readonly seats: readonly WhoSeatItem[];
  readonly old: readonly WhoOldItem[];
}

export interface WhoSearchMatch {
  readonly kind: "resident" | "guest" | "seat" | "old";
  readonly id: string;
  readonly did: string;
  readonly slug: string;
  readonly name: string;
  readonly handle: string;
  readonly roles?: readonly WhoRole[];
  readonly seatState?: "open" | "claimed" | "expired";
  readonly seatCid?: string;
  readonly seatCode?: string;
}

export interface WhoSearchOutput {
  readonly query: string;
  readonly count: number;
  readonly matches: readonly WhoSearchMatch[];
}

export interface WhoShowOutput {
  readonly kind: "resident" | "guest" | "seat" | "old";
  readonly id: string;
  readonly did: string;
  readonly slug: string;
  readonly name: string;
  readonly handle: string;
  readonly resident?: WhoResidentItem;
  readonly guest?: WhoGuestItem;
  readonly seat?: WhoSeatItem;
  readonly old?: WhoOldItem;
  readonly space?: WhoSpace;
}

export interface IssueSeatOutput {
  readonly cid: string;
  readonly code: string;
  readonly shortCode: string;
  readonly name: string;
  readonly until: number;
}

export interface SeatLinkOutput {
  readonly cid: string;
  readonly name: string;
  readonly code: string;
  readonly created: boolean;
}

export interface AssignSeatOutput {
  readonly cid: string;
  readonly name: string;
  readonly did: string;
}

export interface WithdrawSeatOutput {
  readonly withdrawn: boolean;
  readonly cid: string;
  readonly name: string;
}

export interface RevokeGardenOutput {
  readonly revoked: boolean;
  readonly did: string;
  readonly reason?: string;
}

export interface WhoCommandOps {
  readBoard(): Promise<WhoBoard>;
  readNames(): ReadonlyMap<string, string>;
  readSpaces(): ReadonlyMap<string, WhoSpace>;
  now(): number;
  issue(name: string, until: number): Promise<{ readonly cid: string; readonly code: string }>;
  codeOf(cid: string): Promise<string | undefined>;
  linkOf(cid: string): Promise<string>;
  assign(cid: string, did: string): Promise<void>;
  withdraw(cid: string): Promise<void>;
  revokeGarden(did: string, reason?: string): Promise<void>;
}

const residentSchema = s.object({
  did: s.doc(s.string(), "Resident DID"),
  slug: s.doc(s.string(), "Person @handle or short u-code"),
  name: s.doc(s.string(), "Display name"),
  handle: s.doc(s.string(), "Claimed garden handle, or empty"),
  roles: s.array(s.oneOf("coordinator", "curator", "inviter")),
  since: s.optional(s.doc(s.int(), "Admission timestamp in milliseconds")),
});

const guestSchema = s.object({
  did: s.doc(s.string(), "Visitor DID"),
  slug: s.doc(s.string(), "Person @handle or short u-code"),
  name: s.doc(s.string(), "Display name"),
  handle: s.doc(s.string(), "Claimed garden handle, or empty"),
  garden: s.doc(s.boolean(), "Whether the visitor has an active public garden"),
  services: s.array(s.string()),
  full: s.array(s.string()),
  monthMicros: s.int(),
  at: s.optional(s.int()),
});

const seatClaimSchema = s.object({
  by: s.string(),
  at: s.int(),
  assigned: s.optional(s.string()),
});

const seatSchema = s.object({
  cid: s.doc(s.string(), "Reserved visa invite record CID"),
  code: s.doc(s.string(), "Short deterministic code for CLI addressing"),
  name: s.doc(s.string(), "Reserved handle name"),
  by: s.doc(s.string(), "Issuing coordinator DID"),
  at: s.doc(s.int(), "Issue timestamp in milliseconds"),
  until: s.doc(s.int(), "Expiry timestamp in milliseconds"),
  state: s.oneOf("open", "claimed", "expired"),
  claim: s.optional(seatClaimSchema),
  pending: s.boolean(),
});

const oldSchema = s.object({
  did: s.doc(s.string(), "Legacy V0.2 DID"),
  slug: s.doc(s.string(), "Person @handle or short u-code"),
  name: s.doc(s.string(), "Display name"),
  handle: s.doc(s.string(), "Legacy handle"),
});

const spaceSchema = s.object({
  used: s.int(),
  quota: s.int(),
});

const matchSchema = s.object({
  kind: s.oneOf("resident", "guest", "seat", "old"),
  id: s.string(),
  did: s.string(),
  slug: s.string(),
  name: s.string(),
  handle: s.string(),
  roles: s.optional(s.array(s.oneOf("coordinator", "curator", "inviter"))),
  seatState: s.optional(s.oneOf("open", "claimed", "expired")),
  seatCid: s.optional(s.string()),
  seatCode: s.optional(s.string()),
});

interface WhoCommandArgs {
  readonly list: {
    readonly kind?: WhoListKind;
    readonly limit?: number;
  };
  readonly search: {
    readonly query: string;
    readonly kind?: WhoListKind;
    readonly limit?: number;
  };
  readonly show: {
    readonly target: string;
  };
  readonly issue: {
    readonly name: string;
    readonly until?: number;
    readonly days?: number;
  };
  readonly link: {
    readonly seat: string;
  };
  readonly assign: {
    readonly seat: string;
    readonly person: string;
  };
  readonly withdraw: {
    readonly seat: string;
  };
  readonly revokeGarden: {
    readonly person: string;
    readonly reason?: string;
  };
}

interface WhoCommandRet {
  readonly list: WhoListOutput;
  readonly search: WhoSearchOutput;
  readonly show: WhoShowOutput;
  readonly issue: IssueSeatOutput;
  readonly link: SeatLinkOutput;
  readonly assign: AssignSeatOutput;
  readonly withdraw: WithdrawSeatOutput;
  readonly revokeGarden: RevokeGardenOutput;
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  return {
    ok: false,
    error: {
      ...base,
      ...(overrides?.code !== undefined ? { code: overrides.code } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function allPeopleDids(board: WhoBoard): string[] {
  return [...board.residents.map((r) => r.did), ...board.guests.map((g) => g.did), ...board.old.map((o) => o.did)];
}

function displayNameOf(did: string, handle: string, names: ReadonlyMap<string, string>): string {
  const known = names.get(did);
  if (known && known.trim() !== "") return known;
  if (handle !== "") return `@${handle}`;
  return shortName(did);
}

function serializeResident(r: WhoResident, peers: readonly string[], names: ReadonlyMap<string, string>): WhoResidentItem {
  return {
    did: r.did,
    slug: personSlug(r.did, r.handle || undefined, peers),
    name: displayNameOf(r.did, r.handle, names),
    handle: r.handle,
    roles: r.roles,
    ...(r.since === undefined ? {} : { since: r.since }),
  };
}

function serializeGuest(g: WhoGuest, peers: readonly string[], names: ReadonlyMap<string, string>): WhoGuestItem {
  return {
    did: g.did,
    slug: personSlug(g.did, g.handle || undefined, peers),
    name: displayNameOf(g.did, g.handle, names),
    handle: g.handle,
    garden: g.garden,
    services: g.services,
    full: g.full,
    monthMicros: g.monthMicros,
    ...(g.at === undefined ? {} : { at: g.at }),
  };
}

function serializeSeat(seat: WhoSeat, codes: ReadonlyMap<string, string>): WhoSeatItem {
  return {
    cid: seat.cid,
    code: codes.get(seat.cid) ?? shortCodeOfId(seat.cid, codes),
    name: seat.name,
    by: seat.by,
    at: seat.at,
    until: seat.until,
    state: seat.state,
    ...(seat.claim ? { claim: seat.claim } : {}),
    pending: seat.pending,
  };
}

function serializeOld(o: WhoOld, peers: readonly string[], names: ReadonlyMap<string, string>): WhoOldItem {
  return {
    did: o.did,
    slug: personSlug(o.did, o.handle || undefined, peers),
    name: displayNameOf(o.did, o.handle, names),
    handle: o.handle,
  };
}

function resolveSeatTarget(target: string, seats: readonly WhoSeat[], codes: ReadonlyMap<string, string>): WhoSeat | undefined {
  const raw = target.trim();
  if (raw === "") return undefined;
  const clean = raw.startsWith("visa:") ? raw.slice(5) : raw;
  const bySlug = resolveRecordSlug(
    clean,
    seats,
    (seat) => seat.cid,
    (seat) => seat.name,
    codes,
  );
  if (bySlug) return bySlug;
  const handle = clean.replace(/^@+/, "").toLowerCase();
  if (handle === "") return undefined;
  return seats.find((seat) => seat.state === "open" && seat.name === handle) ?? seats.find((seat) => seat.name === handle);
}

function resolvePersonTarget(target: string, board: WhoBoard): string | undefined {
  const raw = target.trim();
  if (raw === "") return undefined;
  const handleByDid = new Map<string, string>();
  const didByHandle = new Map<string, string>();
  for (const r of board.residents) {
    if (r.handle) {
      handleByDid.set(r.did, r.handle);
      didByHandle.set(r.handle.toLowerCase(), r.did);
    }
  }
  for (const g of board.guests) {
    if (g.handle) {
      handleByDid.set(g.did, g.handle);
      didByHandle.set(g.handle.toLowerCase(), g.did);
    }
  }
  for (const o of board.old) {
    if (o.handle) {
      handleByDid.set(o.did, o.handle);
      didByHandle.set(o.handle.toLowerCase(), o.did);
    }
  }
  const peers = allPeopleDids(board);
  const direct = resolvePersonSlug(raw, peers, {
    handleOf: (did) => handleByDid.get(did),
    didOfHandle: (h) => didByHandle.get(h),
  });
  if (direct) return direct;
  const bareHandle = raw.toLowerCase();
  return didByHandle.get(bareHandle);
}

function sliceLimit<T>(items: readonly T[], limit: number | undefined): readonly T[] {
  if (limit === undefined) return items;
  return items.slice(0, Math.max(0, Math.trunc(limit)));
}

export function whoCommands(ops: WhoCommandOps) {
  return defineCommands<WhoCommandArgs, WhoCommandRet>({
    list: {
      doc: "List residents, visitors, reserved visas, and unclaimed V0.2 accounts in the current city.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("all", "residents", "guests", "seats", "old"), "Category filter (default all)")),
        limit: s.optional(s.doc(s.int(), "Maximum items per category")),
      }),
      ret: s.object({
        can: s.boolean(),
        closed: s.int(),
        me: s.string(),
        residents: s.array(residentSchema),
        guests: s.array(guestSchema),
        seats: s.array(seatSchema),
        old: s.array(oldSchema),
      }),
      async run(args): Promise<ActionOutcome<WhoListOutput>> {
        try {
          const board = await ops.readBoard();
          const names = ops.readNames();
          const peers = allPeopleDids(board);
          const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));
          const kind = args.kind ?? "all";
          const residents =
            kind === "all" || kind === "residents"
              ? sliceLimit(
                  board.residents.map((r) => serializeResident(r, peers, names)),
                  args.limit,
                )
              : [];
          const guests =
            kind === "all" || kind === "guests"
              ? sliceLimit(
                  board.guests.map((g) => serializeGuest(g, peers, names)),
                  args.limit,
                )
              : [];
          const rawSeats = kind === "all" ? board.seats.filter((seat) => seat.state !== "claimed") : kind === "seats" ? board.seats : [];
          const seats = sliceLimit(
            rawSeats.map((seat) => serializeSeat(seat, seatCodes)),
            args.limit,
          );
          const old =
            kind === "all" || kind === "old"
              ? sliceLimit(
                  board.old.map((o) => serializeOld(o, peers, names)),
                  args.limit,
                )
              : [];
          return {
            ok: true,
            data: {
              can: board.can,
              closed: board.closed,
              me: board.me,
              residents,
              guests,
              seats,
              old,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry who.list.");
        }
      },
    },
    search: {
      doc: "Search residents, visitors, reserved visas, and V0.2 accounts by name, @handle, DID, or visa code.",
      effect: "read",
      args: s.object({
        query: s.doc(s.text(256), "Name, @handle, DID, or reserved visa code to match"),
        kind: s.optional(s.doc(s.oneOf("all", "residents", "guests", "seats", "old"), "Category filter (default all)")),
        limit: s.optional(s.doc(s.int(), "Maximum matches to return")),
      }),
      ret: s.object({
        query: s.string(),
        count: s.int(),
        matches: s.array(matchSchema),
      }),
      async run(args): Promise<ActionOutcome<WhoSearchOutput>> {
        try {
          const board = await ops.readBoard();
          const names = ops.readNames();
          const peers = allPeopleDids(board);
          const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));
          const needle = args.query.trim().toLowerCase().replace(/^@+/, "");
          const kind = args.kind ?? "all";
          const all: WhoSearchMatch[] = [];

          if (kind === "all" || kind === "seats") {
            for (const seat of board.seats) {
              if (kind === "all" && seat.state === "claimed") continue;
              const code = seatCodes.get(seat.cid) ?? shortCodeOfId(seat.cid, seatCodes);
              const did = seatDid(seat.cid);
              if (
                seat.name.toLowerCase().includes(needle) ||
                seat.cid.toLowerCase().includes(needle) ||
                code.toLowerCase().includes(needle) ||
                did.toLowerCase().includes(needle)
              ) {
                all.push({
                  kind: "seat",
                  id: `visa:${seat.cid}`,
                  did,
                  slug: `@${seat.name}`,
                  name: `@${seat.name}`,
                  handle: seat.name,
                  seatState: seat.state,
                  seatCid: seat.cid,
                  seatCode: code,
                });
              }
            }
          }

          if (kind === "all" || kind === "residents") {
            for (const r of board.residents) {
              const item = serializeResident(r, peers, names);
              if (
                item.name.toLowerCase().includes(needle) ||
                item.handle.toLowerCase().includes(needle) ||
                item.did.toLowerCase().includes(needle) ||
                item.slug.toLowerCase().includes(needle)
              ) {
                all.push({
                  kind: "resident",
                  id: item.did,
                  did: item.did,
                  slug: item.slug,
                  name: item.name,
                  handle: item.handle,
                  roles: item.roles,
                });
              }
            }
          }

          if (kind === "all" || kind === "guests") {
            for (const g of board.guests) {
              const item = serializeGuest(g, peers, names);
              if (
                item.name.toLowerCase().includes(needle) ||
                item.handle.toLowerCase().includes(needle) ||
                item.did.toLowerCase().includes(needle) ||
                item.slug.toLowerCase().includes(needle)
              ) {
                all.push({
                  kind: "guest",
                  id: item.did,
                  did: item.did,
                  slug: item.slug,
                  name: item.name,
                  handle: item.handle,
                });
              }
            }
          }

          if (kind === "all" || kind === "old") {
            for (const o of board.old) {
              const item = serializeOld(o, peers, names);
              if (
                item.name.toLowerCase().includes(needle) ||
                item.handle.toLowerCase().includes(needle) ||
                item.did.toLowerCase().includes(needle) ||
                item.slug.toLowerCase().includes(needle)
              ) {
                all.push({
                  kind: "old",
                  id: item.did,
                  did: item.did,
                  slug: item.slug,
                  name: item.name,
                  handle: item.handle,
                });
              }
            }
          }

          const matches = sliceLimit(all, args.limit);
          return {
            ok: true,
            data: {
              query: args.query.trim(),
              count: all.length,
              matches,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry who.search.");
        }
      },
    },
    show: {
      doc: "Inspect one resident, visitor, V0.2 account, or reserved visa by @handle, u-code, DID, or visa code.",
      effect: "read",
      args: s.object({
        target: s.doc(s.text(256), "Person @handle, u-code, DID, or reserved visa short code / CID"),
      }),
      ret: s.object({
        kind: s.oneOf("resident", "guest", "seat", "old"),
        id: s.string(),
        did: s.string(),
        slug: s.string(),
        name: s.string(),
        handle: s.string(),
        resident: s.optional(residentSchema),
        guest: s.optional(guestSchema),
        seat: s.optional(seatSchema),
        old: s.optional(oldSchema),
        space: s.optional(spaceSchema),
      }),
      errs: {
        not_found: "No matching person or reserved visa was found.",
      },
      async run({ target }): Promise<ActionOutcome<WhoShowOutput>> {
        try {
          const board = await ops.readBoard();
          const names = ops.readNames();
          const spaces = ops.readSpaces();
          const peers = allPeopleDids(board);
          const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));

          const personDid = resolvePersonTarget(target, board);
          if (personDid !== undefined) {
            const res = board.residents.find((r) => r.did === personDid);
            if (res) {
              const item = serializeResident(res, peers, names);
              const space = spaces.get(res.did);
              return {
                ok: true,
                data: {
                  kind: "resident",
                  id: item.did,
                  did: item.did,
                  slug: item.slug,
                  name: item.name,
                  handle: item.handle,
                  resident: item,
                  ...(space ? { space } : {}),
                },
              };
            }
            const guest = board.guests.find((g) => g.did === personDid);
            if (guest) {
              const item = serializeGuest(guest, peers, names);
              const space = spaces.get(guest.did);
              return {
                ok: true,
                data: {
                  kind: "guest",
                  id: item.did,
                  did: item.did,
                  slug: item.slug,
                  name: item.name,
                  handle: item.handle,
                  guest: item,
                  ...(space ? { space } : {}),
                },
              };
            }
            const old = board.old.find((o) => o.did === personDid);
            if (old) {
              const item = serializeOld(old, peers, names);
              const space = spaces.get(old.did);
              return {
                ok: true,
                data: {
                  kind: "old",
                  id: item.did,
                  did: item.did,
                  slug: item.slug,
                  name: item.name,
                  handle: item.handle,
                  old: item,
                  ...(space ? { space } : {}),
                },
              };
            }
          }

          const seat = resolveSeatTarget(target, board.seats, seatCodes);
          if (seat) {
            const item = serializeSeat(seat, seatCodes);
            const did = seatDid(seat.cid);
            return {
              ok: true,
              data: {
                kind: "seat",
                id: `visa:${seat.cid}`,
                did,
                slug: `@${seat.name}`,
                name: `@${seat.name}`,
                handle: seat.name,
                seat: item,
              },
            };
          }

          return {
            ok: false,
            error: {
              code: "not_found",
              field: "target",
              retryable: false,
              messageKey: "No one here",
              nextStep: "Run who.list or who.search to find valid @handles, DIDs, or reserved visa codes.",
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry who.show.");
        }
      },
    },
    issue: {
      doc: "Issue a reserved visa for a handle (coordinators only).",
      effect: "write",
      args: s.object({
        name: s.doc(s.text(64), "Reserved handle (2 to 32 lowercase letters, numbers, or hyphens)"),
        until: s.optional(s.doc(s.int(), "Expiry timestamp in milliseconds (omit or pass 0 for no expiry)")),
        days: s.optional(s.doc(s.int(), "Validity period in days (alternative to until)")),
      }),
      ret: s.object({
        cid: s.string(),
        code: s.string(),
        shortCode: s.string(),
        name: s.string(),
        until: s.int(),
      }),
      errs: {
        invalid: "Reserved handle or expiry is invalid.",
        forbidden: "Only coordinators can manage reserved visas.",
        conflict: "This name is already reserved.",
      },
      async run(args): Promise<ActionOutcome<IssueSeatOutput>> {
        const handle = args.name.trim().replace(/^@+/, "").toLowerCase();
        if (!SITE_NAME.test(handle)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "name",
              retryable: false,
              messageKey: "A name is 2 to 32 lowercase letters, numbers or hyphens.",
              nextStep: "Pass a --name with 2 to 32 lowercase letters, numbers, or hyphens.",
            },
          };
        }
        const now = ops.now();
        let until: number;
        if (args.until !== undefined && args.until !== 0) {
          until = args.until;
        } else if (args.days !== undefined && args.days !== 0) {
          if (args.days < 0) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "days",
                retryable: false,
                messageKey: "Choose how long the visa is valid.",
                nextStep: "Pass a positive --days value or omit both --days and --until for no expiry.",
              },
            };
          }
          until = now + args.days * DAY_MS;
        } else {
          until = FOREVER;
        }
        if (!Number.isSafeInteger(until) || until <= now) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "until",
              retryable: false,
              messageKey: "Choose how long the visa is valid.",
              nextStep: "Pass an --until timestamp in the future, a positive --days count, or omit both for no expiry.",
            },
          };
        }
        try {
          const opened = await ops.issue(handle, until);
          const board = await ops.readBoard();
          const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));
          const shortCode = seatCodes.get(opened.cid) ?? shortCodeOfId(opened.cid, seatCodes);
          return {
            ok: true,
            data: {
              cid: opened.cid,
              code: opened.code,
              shortCode,
              name: handle,
              until,
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const code: ActionErrorCode | undefined = msg.includes("Only coordinators")
            ? "forbidden"
            : msg.includes("already reserved")
              ? "conflict"
              : undefined;
          return fail(err, "Verify coordinator permissions, handle availability, and network connection, then retry who.issue.", {
            ...(code ? { code } : {}),
          });
        }
      },
    },
    link: {
      doc: "Return the invitation code for an open reserved visa, creating a new coordinator link if none is saved on this device.",
      effect: "write",
      args: s.object({
        seat: s.doc(s.text(256), "Reserved visa CID, short code, or @name"),
      }),
      ret: s.object({
        cid: s.string(),
        name: s.string(),
        code: s.string(),
        created: s.boolean(),
      }),
      errs: {
        not_found: "Reserved visa not found.",
        forbidden: "Only coordinators can manage reserved visas.",
      },
      async run({ seat }): Promise<ActionOutcome<SeatLinkOutput>> {
        try {
          const board = await ops.readBoard();
          const seatCodes = recordCodeMap(board.seats.map((item) => item.cid));
          const found = resolveSeatTarget(seat, board.seats, seatCodes);
          const cid = found?.cid ?? (seat.trim().startsWith("visa:") ? seat.trim().slice(5) : seat.trim());
          const name = found?.name ?? "";
          const existing = await ops.codeOf(cid);
          if (existing !== undefined) {
            return {
              ok: true,
              data: { cid, name, code: existing, created: false },
            };
          }
          const createdCode = await ops.linkOf(cid);
          return {
            ok: true,
            data: { cid, name, code: createdCode, created: true },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const code: ActionErrorCode | undefined = msg.includes("Only coordinators")
            ? "forbidden"
            : msg.includes("no longer open")
              ? "not_found"
              : undefined;
          return fail(err, "Verify the reserved visa is open via who.list and retry who.link as a coordinator.", {
            ...(code ? { code } : {}),
          });
        }
      },
    },
    assign: {
      doc: "Assign an open reserved visa to an existing resident or visitor by @handle, u-code, or DID (coordinators only).",
      effect: "write",
      args: s.object({
        seat: s.doc(s.text(256), "Open reserved visa CID, short code, or @name"),
        person: s.doc(s.text(256), "Target person @handle, u-code, or DID"),
      }),
      ret: s.object({
        cid: s.string(),
        name: s.string(),
        did: s.string(),
      }),
      errs: {
        invalid: "Target is not a valid identity.",
        not_found: "Reserved visa or target person not found.",
        forbidden: "Only coordinators can manage reserved visas.",
      },
      async run({ seat, person }): Promise<ActionOutcome<AssignSeatOutput>> {
        try {
          const board = await ops.readBoard();
          const seatCodes = recordCodeMap(board.seats.map((item) => item.cid));
          const found = resolveSeatTarget(seat, board.seats, seatCodes);
          const cid = found?.cid ?? (seat.trim().startsWith("visa:") ? seat.trim().slice(5) : seat.trim());
          const resolved = resolvePersonTarget(person, board) ?? person.trim();
          if (!assignable(resolved)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "person",
                retryable: false,
                messageKey: "This is not someone's identity.",
                nextStep: "Pass a registered person's @handle, u-code, or DID (inspect via who.list).",
              },
            };
          }
          await ops.assign(cid, resolved);
          return {
            ok: true,
            data: { cid, name: found?.name ?? "", did: resolved },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const code: ActionErrorCode | undefined = msg.includes("Only coordinators")
            ? "forbidden"
            : msg.includes("no longer open")
              ? "not_found"
              : undefined;
          return fail(err, "Check that the visa is still open via who.list and retry who.assign.", {
            ...(code ? { code } : {}),
          });
        }
      },
    },
    withdraw: {
      doc: "Withdraw an open reserved visa and clean up its staged site records (coordinators only).",
      effect: "write",
      args: s.object({
        seat: s.doc(s.text(256), "Open reserved visa CID, short code, or @name"),
      }),
      ret: s.object({
        withdrawn: s.boolean(),
        cid: s.string(),
        name: s.string(),
      }),
      errs: {
        not_found: "Reserved visa is no longer open.",
        forbidden: "Only coordinators can manage reserved visas.",
      },
      async run({ seat }): Promise<ActionOutcome<WithdrawSeatOutput>> {
        try {
          const board = await ops.readBoard();
          const seatCodes = recordCodeMap(board.seats.map((item) => item.cid));
          const found = resolveSeatTarget(seat, board.seats, seatCodes);
          const cid = found?.cid ?? (seat.trim().startsWith("visa:") ? seat.trim().slice(5) : seat.trim());
          await ops.withdraw(cid);
          return {
            ok: true,
            data: { withdrawn: true, cid, name: found?.name ?? "" },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const code: ActionErrorCode | undefined = msg.includes("Only coordinators")
            ? "forbidden"
            : msg.includes("no longer open")
              ? "not_found"
              : undefined;
          return fail(err, "Verify the reserved visa is open via who.list and retry who.withdraw.", {
            ...(code ? { code } : {}),
          });
        }
      },
    },
    revokeGarden: {
      doc: "Take down a non-resident visitor's public garden and release their handle (coordinators only).",
      effect: "write",
      args: s.object({
        person: s.doc(s.text(256), "Visitor @handle, u-code, or DID"),
        reason: s.optional(s.doc(s.string(160), "Optional revocation reason")),
      }),
      ret: s.object({
        revoked: s.boolean(),
        did: s.string(),
        reason: s.optional(s.string()),
      }),
      errs: {
        invalid: "Target is not a valid identity or is a city resident.",
        forbidden: "Only coordinators can manage reserved visas.",
      },
      async run({ person, reason }): Promise<ActionOutcome<RevokeGardenOutput>> {
        try {
          const board = await ops.readBoard();
          const resolved = resolvePersonTarget(person, board) ?? person.trim();
          if (!assignable(resolved)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "person",
                retryable: false,
                messageKey: "This is not someone's identity.",
                nextStep: "Pass a visitor's @handle, u-code, or DID (inspect via who.list --kind guests).",
              },
            };
          }
          await ops.revokeGarden(resolved, reason);
          const trimmed = (reason ?? "").trim().slice(0, 160);
          return {
            ok: true,
            data: {
              revoked: true,
              did: resolved,
              ...(trimmed === "" ? {} : { reason: trimmed }),
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const code: ActionErrorCode | undefined = msg.includes("Only coordinators")
            ? "forbidden"
            : msg.includes("Residents cannot be revoked")
              ? "invalid"
              : undefined;
          return fail(err, "Confirm the target is a non-resident visitor via who.list --kind guests, then retry.", {
            ...(code ? { code } : {}),
          });
        }
      },
    },
  });
}

export type WhoCommands = ReturnType<typeof whoCommands>;
