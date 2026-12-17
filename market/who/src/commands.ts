import {
  type ActionErrorCode,
  type ActionOutcome,
  assignable,
  type CommandData,
  type CommandDefinition,
  defineCommands,
  modelPreview,
  personSlug,
  recordCodeMap,
  refused,
  resolvePersonSlug,
  resolveRecordSlug,
  runCommand,
  type Schema,
  SITE_NAME,
  s,
  seatDid,
  shortCodeOfId,
  shortName,
} from "@pol/app-kit";
import type { WhoBoard, WhoGuest, WhoOld, WhoResident, WhoRole, WhoSeat, WhoSpace } from "./model.ts";

const FOREVER = 8.64e15;
const DAY_MS = 86_400_000;
const V02 = /^did:v02:[0-9a-f]{64}$/;

export type WhoListKind = "all" | "residents" | "guests" | "seats" | "old";

interface WhoSearchMatch {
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
  roles: s.optional(s.array(s.oneOf("coordinator", "curator", "inviter"))),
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

function errorCodeOfMessage(msg: string): ActionErrorCode | undefined {
  if (msg.includes("Only coordinators")) return "forbidden";
  if (msg.includes("already reserved")) return "conflict";
  if (msg.includes("no longer open")) return "not_found";
  if (msg.includes("Residents cannot be revoked") || msg.includes("already claimed")) return "invalid";
  return undefined;
}

async function runMapped<T>(fn: () => Promise<T>, nextStep: string) {
  const res = await runCommand(fn, nextStep);
  if (res.ok) return res;
  const code = errorCodeOfMessage(res.error.messageKey);
  return code ? { ok: false as const, error: { ...res.error, code } } : res;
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

function serializeResident(r: WhoResident, peers: readonly string[], names: ReadonlyMap<string, string>) {
  return {
    did: r.did,
    slug: personSlug(r.did, r.handle || undefined, peers),
    name: displayNameOf(r.did, r.handle, names),
    handle: r.handle,
    roles: r.roles,
    ...(r.since === undefined ? {} : { since: r.since }),
  };
}

function serializeGuest(g: WhoGuest, peers: readonly string[], names: ReadonlyMap<string, string>) {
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

function serializeSeat(seat: WhoSeat, codes: ReadonlyMap<string, string>) {
  return {
    cid: seat.cid,
    code: codes.get(seat.cid) ?? shortCodeOfId(seat.cid, codes),
    name: seat.name,
    by: seat.by,
    at: seat.at,
    until: seat.until,
    state: seat.state,
    ...(seat.roles ? { roles: seat.roles } : {}),
    ...(seat.claim ? { claim: seat.claim } : {}),
    pending: seat.pending,
  };
}

function serializeOld(o: WhoOld, peers: readonly string[], names: ReadonlyMap<string, string>) {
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
  for (const list of [board.residents, board.guests, board.old]) {
    for (const entry of list) {
      if (entry.handle) {
        handleByDid.set(entry.did, entry.handle);
        didByHandle.set(entry.handle.toLowerCase(), entry.did);
      }
    }
  }
  const direct = resolvePersonSlug(raw, allPeopleDids(board), {
    handleOf: (did) => handleByDid.get(did),
    didOfHandle: (h) => didByHandle.get(h),
  });
  return direct ?? didByHandle.get(raw.toLowerCase());
}

const CURSOR_ARG = s.optional(s.doc(s.string(256), "Pagination cursor from a previous call"));

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { items: all };
  let start = 0;
  if (trimmed !== "") {
    const byKey = all.findIndex((item) => keyOf(item) === trimmed);
    if (byKey >= 0) {
      start = byKey + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  const end = start + items.length;
  if (end >= all.length || items.length === 0) return { items };
  const last = items.at(-1);
  const token = last !== undefined ? keyOf(last) : String(end);
  return { items, nextCursor: token !== "" ? token : String(end) };
}

function multiPageWindow(
  lengths: readonly number[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly active: boolean; readonly start: number; readonly end?: number; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { active: false, start: 0 };
  const maxLen = lengths.reduce((m, n) => Math.max(m, n), 0);
  const m = trimmed === "" ? undefined : /^(?:offset:)?(\d+)$/.exec(trimmed);
  const start = trimmed === "" ? 0 : m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? start + cap : undefined;
  const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
  return {
    active: true,
    start,
    ...(end !== undefined ? { end } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

function resolveSeatRef(seat: string, board: WhoBoard): { readonly cid: string; readonly name: string } {
  const seatCodes = recordCodeMap(board.seats.map((item) => item.cid));
  const found = resolveSeatTarget(seat, board.seats, seatCodes);
  const trimmed = seat.trim();
  const cid = found?.cid ?? (trimmed.startsWith("visa:") ? trimmed.slice(5) : trimmed);
  return { cid, name: found?.name ?? "" };
}

function cmd<Args = Readonly<Record<never, never>>, Ret = unknown>(
  def: Omit<CommandDefinition<Args, Ret>, "run"> & { readonly run: (args: NoInfer<Args>) => Promise<ActionOutcome<Ret>> },
) {
  return def;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> | undefined } ? A : Readonly<Record<never, never>>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export function whoCommands(ops: WhoCommandOps) {
  const defs = {
    list: cmd({
      doc: "List residents, visitors, reserved visas, and unclaimed V0.2 accounts in the current city.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("all", "residents", "guests", "seats", "old"), "Category filter (default all)")),
        limit: s.optional(s.doc(s.int(), "Maximum items per category")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        can: s.boolean(),
        closed: s.int(),
        me: s.string(),
        residents: s.array(residentSchema),
        guests: s.array(guestSchema),
        seats: s.array(seatSchema),
        old: s.array(oldSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry who.list.",
      async run(args) {
        const board = await ops.readBoard();
        const names = ops.readNames();
        const peers = allPeopleDids(board);
        const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));
        const kind = args.kind ?? "all";
        const allResidents = kind === "all" || kind === "residents" ? board.residents.map((r) => serializeResident(r, peers, names)) : [];
        const allGuests = kind === "all" || kind === "guests" ? board.guests.map((g) => serializeGuest(g, peers, names)) : [];
        const rawSeats = kind === "all" ? board.seats.filter((seat) => seat.state !== "claimed") : kind === "seats" ? board.seats : [];
        const allSeats = rawSeats.map((seat) => serializeSeat(seat, seatCodes));
        const allOld = kind === "all" || kind === "old" ? board.old.map((o) => serializeOld(o, peers, names)) : [];
        const win = multiPageWindow([allResidents.length, allGuests.length, allSeats.length, allOld.length], args.limit, args.cursor);
        return {
          ok: true,
          data: {
            can: board.can,
            closed: board.closed,
            me: board.me,
            residents: win.active ? allResidents.slice(win.start, win.end) : allResidents,
            guests: win.active ? allGuests.slice(win.start, win.end) : allGuests,
            seats: win.active ? allSeats.slice(win.start, win.end) : allSeats,
            old: win.active ? allOld.slice(win.start, win.end) : allOld,
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
      toModelOutput: (out) =>
        modelPreview(
          [
            `${out.residents.length} residents, ${out.guests.length} visitors, ${out.seats.length} reserved visas, ${out.old.length} V0.2 accounts.`,
            ...out.residents.map((r) => `- resident ${r.slug} ${r.name}${r.roles.length ? ` [${r.roles.join(", ")}]` : ""}`),
            ...out.guests.map((g) => `- visitor ${g.slug} ${g.name}`),
            ...out.seats.map((seat) => `- visa ${seat.code} ${seat.name} ${seat.state}`),
            ...out.old.map((o) => `- v0.2 ${o.slug} ${o.name}`),
            out.nextCursor ? `More: call who.list with cursor ${out.nextCursor}.` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          "Pass kind or a smaller limit to narrow the list.",
        ),
    }),
    search: cmd({
      doc: "Search residents, visitors, reserved visas, and V0.2 accounts by name, @handle, DID, or visa code.",
      effect: "read",
      args: s.object({
        query: s.doc(s.text(256), "Name, @handle, DID, or reserved visa code to match"),
        kind: s.optional(s.doc(s.oneOf("all", "residents", "guests", "seats", "old"), "Category filter (default all)")),
        limit: s.optional(s.doc(s.int(), "Maximum matches to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        query: s.string(),
        count: s.int(),
        matches: s.array(matchSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry who.search.",
      async run(args) {
        const board = await ops.readBoard();
        const names = ops.readNames();
        const peers = allPeopleDids(board);
        const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));
        const needle = args.query.trim().toLowerCase().replace(/^@+/, "");
        const kind = args.kind ?? "all";
        const all: WhoSearchMatch[] = [];
        const matchesText = (...fields: readonly string[]) => fields.some((f) => f.toLowerCase().includes(needle));

        if (kind === "all" || kind === "seats") {
          for (const seat of board.seats) {
            if (kind === "all" && seat.state === "claimed") continue;
            const code = seatCodes.get(seat.cid) ?? shortCodeOfId(seat.cid, seatCodes);
            const did = seatDid(seat.cid);
            if (matchesText(seat.name, seat.cid, code, did)) {
              all.push({
                kind: "seat",
                id: `visa:${seat.cid}`,
                did,
                slug: `@${seat.name}`,
                name: `@${seat.name}`,
                handle: seat.name,
                ...(seat.roles ? { roles: seat.roles } : {}),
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
            if (matchesText(item.name, item.handle, item.did, item.slug)) {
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
            if (matchesText(item.name, item.handle, item.did, item.slug)) {
              all.push({ kind: "guest", id: item.did, did: item.did, slug: item.slug, name: item.name, handle: item.handle });
            }
          }
        }
        if (kind === "all" || kind === "old") {
          for (const o of board.old) {
            const item = serializeOld(o, peers, names);
            if (matchesText(item.name, item.handle, item.did, item.slug)) {
              all.push({ kind: "old", id: item.did, did: item.did, slug: item.slug, name: item.name, handle: item.handle });
            }
          }
        }
        const page = paginateItems(all, args.limit, args.cursor, (m) => m.id);
        return {
          ok: true,
          data: {
            query: args.query.trim(),
            count: all.length,
            matches: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    show: cmd({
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
      nextStep: "Check local device storage and retry who.show.",
      async run({ target }) {
        const board = await ops.readBoard();
        const names = ops.readNames();
        const spaces = ops.readSpaces();
        const peers = allPeopleDids(board);
        const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));

        let kind: "resident" | "guest" | "seat" | "old" | undefined;
        let id = "";
        let did = "";
        let slug = "";
        let name = "";
        let handle = "";
        let resident: ReturnType<typeof serializeResident> | undefined;
        let guest: ReturnType<typeof serializeGuest> | undefined;
        let old: ReturnType<typeof serializeOld> | undefined;
        let seat: ReturnType<typeof serializeSeat> | undefined;
        let space: WhoSpace | undefined;

        const personDid = resolvePersonTarget(target, board);
        if (personDid !== undefined) {
          const res = board.residents.find((r) => r.did === personDid);
          const g = res ? undefined : board.guests.find((x) => x.did === personDid);
          const o = res || g ? undefined : board.old.find((x) => x.did === personDid);
          if (res) {
            resident = serializeResident(res, peers, names);
            kind = "resident";
            ({ did, slug, name, handle } = resident);
            id = did;
            space = spaces.get(did);
          } else if (g) {
            guest = serializeGuest(g, peers, names);
            kind = "guest";
            ({ did, slug, name, handle } = guest);
            id = did;
            space = spaces.get(did);
          } else if (o) {
            old = serializeOld(o, peers, names);
            kind = "old";
            ({ did, slug, name, handle } = old);
            id = did;
            space = spaces.get(did);
          }
        }
        if (!kind) {
          const foundSeat = resolveSeatTarget(target, board.seats, seatCodes);
          if (foundSeat) {
            seat = serializeSeat(foundSeat, seatCodes);
            kind = "seat";
            id = `visa:${foundSeat.cid}`;
            did = seatDid(foundSeat.cid);
            slug = `@${foundSeat.name}`;
            name = `@${foundSeat.name}`;
            handle = foundSeat.name;
          }
        }
        if (!kind) {
          return refused(
            "not_found",
            "No one here",
            "target",
            "Run who.list or who.search to find valid @handles, DIDs, or reserved visa codes.",
          );
        }
        return {
          ok: true,
          data: {
            kind,
            id,
            did,
            slug,
            name,
            handle,
            ...(resident ? { resident } : {}),
            ...(guest ? { guest } : {}),
            ...(seat ? { seat } : {}),
            ...(old ? { old } : {}),
            ...(space ? { space } : {}),
          },
        };
      },
    }),
    issue: cmd({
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
      async run(args) {
        const handle = args.name.trim().replace(/^@+/, "").toLowerCase();
        if (!SITE_NAME.test(handle)) {
          return refused(
            "invalid",
            "A name is 2 to 32 lowercase letters, numbers or hyphens.",
            "name",
            "Pass a --name with 2 to 32 lowercase letters, numbers, or hyphens.",
          );
        }
        const now = ops.now();
        let until: number;
        if (args.until !== undefined && args.until !== 0) {
          until = args.until;
        } else if (args.days !== undefined && args.days !== 0) {
          if (args.days < 0) {
            return refused(
              "invalid",
              "Choose how long the visa is valid.",
              "days",
              "Pass a positive --days value or omit both --days and --until for no expiry.",
            );
          }
          until = now + args.days * DAY_MS;
        } else {
          until = FOREVER;
        }
        if (!Number.isSafeInteger(until) || until <= now) {
          return refused(
            "invalid",
            "Choose how long the visa is valid.",
            "until",
            "Pass an --until timestamp in the future, a positive --days count, or omit both for no expiry.",
          );
        }
        return runMapped(async () => {
          const opened = await ops.issue(handle, until);
          const board = await ops.readBoard();
          const seatCodes = recordCodeMap(board.seats.map((seat) => seat.cid));
          return {
            cid: opened.cid,
            code: opened.code,
            shortCode: seatCodes.get(opened.cid) ?? shortCodeOfId(opened.cid, seatCodes),
            name: handle,
            until,
          };
        }, "Verify coordinator permissions, handle availability, and network connection, then retry who.issue.");
      },
    }),
    link: cmd({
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
      run: ({ seat }) =>
        runMapped(async () => {
          const { cid, name } = resolveSeatRef(seat, await ops.readBoard());
          const existing = await ops.codeOf(cid);
          if (existing !== undefined) return { cid, name, code: existing, created: false };
          return { cid, name, code: await ops.linkOf(cid), created: true };
        }, "Verify the reserved visa is open via who.list and retry who.link as a coordinator."),
    }),
    assign: cmd({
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
      nextStep: "Check that the visa is still open via who.list and retry who.assign.",
      async run({ seat, person }) {
        const board = await ops.readBoard();
        const { cid, name } = resolveSeatRef(seat, board);
        const resolved = resolvePersonTarget(person, board) ?? person.trim();
        if (!assignable(resolved)) {
          return refused(
            "invalid",
            "This is not someone's identity.",
            "person",
            "Pass a registered person's @handle, u-code, or DID (inspect via who.list).",
          );
        }
        return runMapped(async () => {
          await ops.assign(cid, resolved);
          return { cid, name, did: resolved };
        }, "Check that the visa is still open via who.list and retry who.assign.");
      },
    }),
    withdraw: cmd({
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
      run: ({ seat }) =>
        runMapped(async () => {
          const { cid, name } = resolveSeatRef(seat, await ops.readBoard());
          await ops.withdraw(cid);
          return { withdrawn: true, cid, name };
        }, "Verify the reserved visa is open via who.list and retry who.withdraw."),
    }),
    revokeGarden: cmd({
      doc: "Take down a non-resident visitor's or unclaimed V0.2 stand-in's public garden and release their handle (coordinators only).",
      effect: "write",
      args: s.object({
        person: s.doc(s.text(256), "Visitor or unclaimed V0.2 @handle, u-code, or DID"),
        reason: s.optional(s.doc(s.string(160), "Optional revocation reason")),
      }),
      ret: s.object({
        revoked: s.boolean(),
        did: s.string(),
        reason: s.optional(s.string()),
      }),
      errs: {
        invalid: "Target is not a valid identity, is a city resident, or has already claimed their V0.2 identity.",
        forbidden: "Only coordinators can manage reserved visas.",
      },
      nextStep: "Confirm the target is a non-resident visitor or unclaimed V0.2 account via who.list, then retry.",
      async run({ person, reason }) {
        const board = await ops.readBoard();
        const resolved = resolvePersonTarget(person, board) ?? person.trim();
        if (!assignable(resolved) && !V02.test(resolved)) {
          return refused(
            "invalid",
            "This is not someone's identity.",
            "person",
            "Pass a visitor or unclaimed V0.2 @handle, u-code, or DID (inspect via who.list).",
          );
        }
        return runMapped(async () => {
          await ops.revokeGarden(resolved, reason);
          const trimmed = (reason ?? "").trim().slice(0, 160);
          return { revoked: true, did: resolved, ...(trimmed === "" ? {} : { reason: trimmed }) };
        }, "Confirm the target is a non-resident visitor or unclaimed V0.2 account via who.list, then retry.");
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type WhoCommands = ReturnType<typeof whoCommands>;
export type IssueSeatOutput = CommandData<WhoCommands["issue"]>;
export type SeatLinkOutput = CommandData<WhoCommands["link"]>;
export type AssignSeatOutput = CommandData<WhoCommands["assign"]>;
export type WithdrawSeatOutput = CommandData<WhoCommands["withdraw"]>;
export type RevokeGardenOutput = CommandData<WhoCommands["revokeGarden"]>;
