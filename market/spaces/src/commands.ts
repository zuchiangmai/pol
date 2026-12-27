import {
  type ActionOutcome,
  type CityHold,
  type CitySpace,
  type CommandDefinition,
  canIssueBadge,
  defineCommands,
  firstFreeSlotStart,
  interactionForm,
  interactionFormSchema,
  isCohortAtomId,
  isRolePermission,
  MAX_ROLE_PERMISSION_LENGTH,
  maxFreeHoursFrom,
  parseVenueQrToken,
  recordCodeMap,
  refused,
  resolvePersonSlug,
  resolveRecordSlug,
  resolveSpaceScreenDef,
  runCommand,
  type Schema,
  type SimpleAccessSpec,
  type SpaceCategory,
  type SpaceKind,
  type SpaceRule,
  s,
  shortCodeOfId,
  spaceCategoryOf,
  spaceConflict,
  venueOptions,
  venueOptionsArgs,
  venueOptionsResult,
  withInteraction,
  ymdOf,
} from "@pol/app-kit";
import {
  BADGE_ABOUT_MAX,
  BADGE_NOTE_MAX,
  BADGE_TITLE_MAX,
  HOLD_NOTE_MAX,
  HOLD_TITLE_MAX,
  REVIEW_WHY_MAX,
  SPACE_ABOUT_MAX,
  SPACE_CREDENTIALS_MAX,
  SPACE_EXHIBITION_MAX,
  SPACE_HIGHLIGHT_MAX,
  SPACE_HOURS_MAX,
  SPACE_NAME_MAX,
  SPACE_PLACE_MAX,
  SPACE_SCREEN_FORM_MAX,
  type SpacePhotoDraft,
  type SpacePictureInput,
  type SpacesBoard,
} from "./model.ts";

interface SpacePhotoCommandInput {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly caption?: string;
}

interface SaveSpaceCommandInput {
  readonly id?: string;
  readonly name: string;
  readonly place?: string;
  readonly kind: SpaceKind;
  readonly category?: SpaceCategory;
  readonly cap?: number;
  readonly hours?: string;
  readonly rule: SpaceRule;
  readonly about?: string;
  readonly exhibition?: string;
  readonly highlights?: readonly string[];
  readonly photos?: readonly SpacePhotoCommandInput[];
  readonly graceMin?: number;
  readonly cooldownDays?: number;
  readonly maxHours?: number;
  readonly reviewMaxHours?: number;
  readonly access?: SimpleAccessSpec;
  readonly stewardBadge?: string;
  readonly stewardPermission?: string;
  readonly screenForm?: string;
}

export interface SpacesCommandOps {
  readBoard(): Promise<SpacesBoard>;
  isClosed?(): boolean;
  hasFiles?(): boolean;
  saveSpace(input: SaveSpaceCommandInput): Promise<string>;
  removeSpace(id: string): Promise<void>;
  book(input: {
    readonly space: string;
    readonly start: number;
    readonly end: number;
    readonly title: string;
    readonly note?: string;
    readonly tz?: string;
    readonly from?: string;
    readonly ref?: string;
    readonly answers?: Readonly<Record<string, unknown>>;
  }): Promise<string>;
  cancelHold(id: string): Promise<void>;
  reviewHold(input: {
    readonly city: string;
    readonly holdId: string;
    readonly decision: "approve" | "decline";
    readonly reason?: string;
  }): Promise<ActionOutcome<void>>;
  uploadPhoto(input: SpacePictureInput): Promise<SpacePhotoDraft>;
  venueQrToken(spaceId: string): Promise<string>;
  checkInHold(holdId: string, qrToken?: string): Promise<void>;
  saveBadge(input: {
    readonly slug?: string;
    readonly title: string;
    readonly about?: string;
    readonly issuerBadge?: string;
  }): Promise<string>;
  grantBadge(input: {
    readonly badge: string;
    readonly subject: string;
    readonly note?: string;
    readonly expiresAt?: number;
  }): Promise<void>;
  revokeBadge(badge: string, subject: string): Promise<void>;
}

const spaceCategorySchema = s.oneOf("studio", "venue", "booth", "meeting", "commons", "coliving");
const spaceKindSchema = s.oneOf("public", "room");
const spaceRuleBaseSchema = s.oneOf("direct", "review");
const spaceRuleSchema: Schema<SpaceRule> = {
  is: (v): v is SpaceRule => v === "direct" || v === "review",
  ...(spaceRuleBaseSchema.field !== undefined ? { field: spaceRuleBaseSchema.field } : {}),
};

const photoInputSchema = s.object({
  cid: s.text(256),
  mime: s.text(120),
  size: s.int(),
  caption: s.optional(s.string(120)),
});

const accessSpecSchema = s.object({
  baseGroup: s.oneOf("member", "resident", "officer", "cohort", "none"),
  needAny: s.doc(
    s.array(s.string(180), SPACE_CREDENTIALS_MAX),
    "Require any listed credential, like badge:artists or permission:Book Studio",
  ),
  pauseCooldown: s.boolean(),
  cohortRef: s.optional(s.string(80)),
});

const spaceSummarySchema = s.object({
  id: s.string(),
  code: s.string(),
  name: s.string(),
  place: s.string(),
  kind: spaceKindSchema,
  category: spaceCategorySchema,
  cap: s.int(),
  hours: s.string(),
  rule: spaceRuleSchema,
  about: s.string(),
  canBookInstant: s.boolean(),
  canBookOpen: s.boolean(),
  canManage: s.boolean(),
  graceMin: s.optional(s.int()),
  maxHours: s.optional(s.int()),
  reviewMaxHours: s.optional(s.int()),
  screenForm: s.optional(s.string()),
  pending: s.boolean(),
});

const holdSummarySchema = s.object({
  id: s.string(),
  code: s.string(),
  key: s.string(),
  space: s.string(),
  spaceCode: s.string(),
  spaceName: s.string(),
  start: s.int(),
  end: s.int(),
  tz: s.string(),
  title: s.string(),
  note: s.optional(s.string()),
  by: s.string(),
  standing: s.oneOf("ok", "wait", "no"),
  why: s.string(),
  eventHold: s.boolean(),
  checkedIn: s.boolean(),
  pending: s.boolean(),
});

const badgeSummarySchema = s.object({
  slug: s.string(),
  title: s.string(),
  about: s.string(),
  includes: s.doc(s.array(s.string()), "Directly included role slugs"),
  permissions: s.doc(s.array(s.string()), "Direct permission names"),
  effectivePermissions: s.doc(s.array(s.string()), "Direct and inherited permission names"),
  holders: s.doc(s.array(s.string()), "Directly assigned member DIDs"),
  members: s.doc(s.array(s.string()), "Direct and inherited member DIDs"),
});

const cityClosedError = () =>
  refused(
    "forbidden",
    "This city has closed. You can no longer change bookings.",
    undefined,
    "Switch to an active city before modifying spaces or bookings.",
  );

const forbiddenManageSpaces = (nextStep: string) =>
  refused("forbidden", "Only coordinators or curators can manage spaces.", undefined, nextStep);

function canManageSpaceOnBoard(snap: SpacesBoard, spaceId: string): boolean {
  return snap.accessBySpace?.get(spaceId)?.canManage === true || snap.canManageCity === true;
}

function resolveSpace(target: string, board: SpacesBoard, codes: ReadonlyMap<string, string>): CitySpace | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const hit = resolveRecordSlug(
    trimmed,
    board.spaces,
    (sp) => sp.id,
    (sp) => sp.name,
    codes,
  );
  if (hit) return hit;
  const low = trimmed.toLowerCase();
  return board.spaces.find((sp) => sp.name.toLowerCase() === low);
}

function resolveHold(target: string, board: SpacesBoard, codes: ReadonlyMap<string, string>): CityHold | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  return (
    resolveRecordSlug(
      trimmed,
      board.holds,
      (h) => h.id,
      (h) => h.title,
      codes,
    ) ?? board.holds.find((h) => h.key === trimmed)
  );
}

function serializeSpace(sp: CitySpace, board: SpacesBoard, codes: ReadonlyMap<string, string>) {
  const access = board.accessBySpace?.get(sp.id);
  return {
    id: sp.id,
    code: codes.get(sp.id) ?? shortCodeOfId(sp.id, codes),
    name: sp.name,
    place: sp.place,
    kind: sp.kind,
    category: spaceCategoryOf(sp),
    cap: sp.cap,
    hours: sp.hours,
    rule: sp.rule,
    about: sp.about,
    canBookInstant: access?.instant === true,
    canBookOpen: access?.open === true,
    canManage: access?.canManage === true || board.canManageCity === true,
    ...(sp.graceMin !== undefined ? { graceMin: sp.graceMin } : {}),
    ...(sp.maxHours !== undefined ? { maxHours: sp.maxHours } : {}),
    ...(sp.reviewMaxHours !== undefined ? { reviewMaxHours: sp.reviewMaxHours } : {}),
    ...(sp.screenForm !== undefined ? { screenForm: sp.screenForm } : {}),
    pending: sp.pending,
  };
}

function serializeHold(
  h: CityHold,
  spaceById: ReadonlyMap<string, CitySpace>,
  spaceCodes: ReadonlyMap<string, string>,
  holdCodes: ReadonlyMap<string, string>,
) {
  return {
    id: h.id,
    code: holdCodes.get(h.id) ?? shortCodeOfId(h.id, holdCodes),
    key: h.key,
    space: h.space,
    spaceCode: spaceCodes.get(h.space) ?? shortCodeOfId(h.space, spaceCodes),
    spaceName: spaceById.get(h.space)?.name ?? h.space,
    start: h.start,
    end: h.end,
    tz: h.tz,
    title: h.title,
    ...(h.note !== undefined ? { note: h.note } : {}),
    by: h.by,
    standing: h.standing,
    why: h.why,
    eventHold: h.eventHold,
    checkedIn: h.checkedIn === true,
    pending: h.pending,
  };
}

async function resolveBadgeTarget(ops: SpacesCommandOps, badge: string, subject: string, action: "granting" | "revoking") {
  if (ops.isClosed?.()) return { error: cityClosedError() };
  const snap = await ops.readBoard();
  const badgeDef = snap.cohorts?.badges.find((b) => b.slug === badge);
  if (!badgeDef || !snap.cohorts) {
    return { error: refused("not_found", "Role not found", "badge", "Run spaces.list to inspect available role badge slugs.") };
  }
  if (!canIssueBadge(badgeDef, snap.cohorts, snap.me)) {
    return {
      error: refused(
        "forbidden",
        "You don’t have permission to grant this role.",
        undefined,
        `Sign in as a coordinator, curator, or delegated badge issuer before ${action} this role.`,
      ),
    };
  }
  const resolved = resolvePersonSlug(subject.trim(), snap.residents ?? []) ?? subject.trim();
  if (resolved === "") {
    return { error: refused("invalid", "Select a resident.", "subject", "Pass a resident DID or @handle in --subject.") };
  }
  return { subject: resolved };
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

const LIMIT_ARG = s.optional(s.doc(s.int(), "Maximum number of items to return"));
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

type BookingSlot = Pick<CityHold, "by" | "space" | "start" | "end">;

export function hasBookingConflict(
  board: SpacesBoard,
  space: string,
  start: number,
  end: number,
  submitting: Iterable<BookingSlot> = [],
): boolean {
  if (spaceConflict(board.holds, space, start, end)) return true;
  const overlaps = (h: BookingSlot) => h.by === board.me && h.space === space && start < h.end && end > h.start;
  for (const slot of submitting) if (overlaps(slot)) return true;
  return board.holds.some((h) => h.standing === "wait" && overlaps(h));
}

export function spacesCommands(ops: SpacesCommandOps) {
  const submitting = new Set<BookingSlot>();
  const defs = {
    list: cmd({
      doc: "List city spaces, active bookings, and space roles from local state.",
      effect: "read",
      args: s.object({
        category: s.optional(s.doc(spaceCategorySchema, "Filter spaces by category")),
        kind: s.optional(s.doc(spaceKindSchema, "Filter spaces by kind (public or room)")),
        q: s.optional(s.doc(s.string(120), "Search spaces and bookings by name, place, or title")),
        standing: s.optional(s.doc(s.oneOf("ok", "wait", "no"), "Filter bookings by review standing")),
        space: s.optional(s.doc(s.string(256), "Filter bookings by space short code, slug, or ID")),
        includeHolds: s.optional(s.doc(s.boolean(), "Include bookings in output (default true)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of spaces and bookings to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        me: s.string(),
        canManage: s.boolean(),
        spaces: s.array(spaceSummarySchema),
        holds: s.array(holdSummarySchema),
        badges: s.array(badgeSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry spaces.list.",
      async run(args) {
        const snap = await ops.readBoard();
        const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
        const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
        const spaceById = new Map(snap.spaces.map((sp) => [sp.id, sp]));
        let spaces = [...snap.spaces];
        if (args.category !== undefined) spaces = spaces.filter((sp) => spaceCategoryOf(sp) === args.category);
        if (args.kind !== undefined) spaces = spaces.filter((sp) => sp.kind === args.kind);
        const needle = args.q?.trim().toLowerCase() ?? "";
        if (needle !== "") {
          spaces = spaces.filter(
            (sp) =>
              sp.name.toLowerCase().includes(needle) || sp.place.toLowerCase().includes(needle) || sp.about.toLowerCase().includes(needle),
          );
        }
        let holds = args.includeHolds === false ? [] : [...snap.holds];
        if (args.space !== undefined && args.space.trim() !== "") {
          const target = resolveSpace(args.space, snap, spaceCodes);
          holds = target ? holds.filter((h) => h.space === target.id) : [];
        }
        if (args.standing !== undefined) holds = holds.filter((h) => h.standing === args.standing);
        if (needle !== "") {
          holds = holds.filter((h) => {
            const spName = spaceById.get(h.space)?.name ?? "";
            return h.title.toLowerCase().includes(needle) || spName.toLowerCase().includes(needle);
          });
        }
        const allSpaces = spaces.map((sp) => serializeSpace(sp, snap, spaceCodes));
        const allHolds = holds.map((h) => serializeHold(h, spaceById, spaceCodes, holdCodes));
        const allBadges = (snap.cohorts?.badges ?? []).map((b) => {
          const holders = b.holders.map((holder) => holder.subject);
          return {
            slug: b.slug,
            title: b.title,
            about: b.about,
            includes: b.includes ?? [],
            permissions: b.permissions ?? [],
            effectivePermissions: b.effectivePermissions ?? b.permissions ?? [],
            holders,
            members: b.members ?? holders,
          };
        });
        const win = multiPageWindow([allSpaces.length, allHolds.length, allBadges.length], args.limit, args.cursor);
        return {
          ok: true,
          data: {
            ...(snap.city ? { city: snap.city } : {}),
            me: snap.me,
            canManage: snap.canManage,
            spaces: win.active ? allSpaces.slice(win.start, win.end) : allSpaces,
            holds: win.active ? allHolds.slice(win.start, win.end) : allHolds,
            badges: win.active ? allBadges.slice(win.start, win.end) : allBadges,
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
    }),
    show: cmd({
      doc: "Inspect a space or booking by short code, slug, or ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Space or booking short code, slug, or ID"),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        kind: s.oneOf("space", "hold"),
        screening: s.optional(interactionFormSchema),
        id: s.string(),
        code: s.string(),
        space: s.optional(spaceSummarySchema),
        hold: s.optional(holdSummarySchema),
        holds: s.array(holdSummarySchema),
        nextFreeStart: s.optional(s.int()),
        nextCursor: s.optional(s.string()),
      }),
      errs: { not_found: "No space or booking matches the given code or ID." },
      nextStep: "Run spaces.list to inspect valid IDs and retry spaces.show.",
      async run({ id, limit, cursor }) {
        const snap = await ops.readBoard();
        const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
        const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
        const spaceById = new Map(snap.spaces.map((sp) => [sp.id, sp]));
        const sp = resolveSpace(id, snap, spaceCodes);
        const hold = sp ? undefined : resolveHold(id, snap, holdCodes);
        if (!sp && !hold) {
          return refused("not_found", "Space or booking not found.", "id", "Run spaces.list to inspect space and booking short codes.");
        }
        const kind: "space" | "hold" = sp ? "space" : "hold";
        const spHolds = sp ? snap.holds.filter((h) => h.space === sp.id) : [];
        const nextFreeStart = sp
          ? firstFreeSlotStart(spHolds, sp.id, ymdOf(snap.todayFrom, snap.zone), snap.zone, snap.now)?.startMs
          : undefined;
        const holdSpace = hold ? spaceById.get(hold.space) : undefined;
        const spaceOut = sp ? serializeSpace(sp, snap, spaceCodes) : holdSpace ? serializeSpace(holdSpace, snap, spaceCodes) : undefined;
        const holdOut = hold ? serializeHold(hold, spaceById, spaceCodes, holdCodes) : undefined;
        const itemId = sp ? sp.id : (hold?.id ?? id);
        const code = sp
          ? (spaceCodes.get(sp.id) ?? shortCodeOfId(sp.id, spaceCodes))
          : (holdCodes.get(itemId) ?? shortCodeOfId(itemId, holdCodes));
        const screening = sp?.screenForm ? interactionForm(resolveSpaceScreenDef(sp, snap.screenDefs)) : undefined;
        const allHolds = spHolds.map((h) => serializeHold(h, spaceById, spaceCodes, holdCodes));
        const page = paginateItems(allHolds, limit, cursor, (h) => h.id);
        return {
          ok: true,
          data: {
            kind,
            id: itemId,
            code,
            ...(spaceOut ? { space: spaceOut } : {}),
            ...(screening ? { screening: { ...screening, open: screening.open && !ops.isClosed?.() } } : {}),
            ...(holdOut ? { hold: holdOut } : {}),
            holds: page.items,
            ...(nextFreeStart !== undefined ? { nextFreeStart } : {}),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    venueOptions: cmd({
      doc: "Find up to 20 local venues by name, address, time and group size.",
      effect: "read",
      args: venueOptionsArgs,
      ret: venueOptionsResult,
      nextStep: "Check local device storage and retry spaces.venueOptions.",
      async run(args) {
        const board = await ops.readBoard();
        if (!board.loaded || !board.city) return { ok: true, data: { items: [] } };
        return { ok: true, data: venueOptions({ ...board, closed: ops.isClosed?.() === true }, args) };
      },
    }),
    availability: cmd({
      doc: "Check whether a space is free for a time range and compute conflict and maximum free duration.",
      effect: "read",
      args: s.object({
        space: s.doc(s.text(256), "Space short code, slug, or ID"),
        start: s.doc(s.int(), "Requested start timestamp in epoch milliseconds"),
        end: s.doc(s.int(), "Requested end timestamp in epoch milliseconds"),
      }),
      ret: s.object({
        spaceId: s.string(),
        spaceCode: s.string(),
        start: s.int(),
        end: s.int(),
        free: s.boolean(),
        conflictId: s.optional(s.string()),
        conflictTitle: s.optional(s.string()),
        maxFreeHours: s.int(),
      }),
      errs: {
        not_found: "Space not found.",
        invalid: "End time must be after start time.",
      },
      nextStep: "Check space ID via spaces.list and retry spaces.availability.",
      async run(args) {
        if (!Number.isFinite(args.start) || !Number.isFinite(args.end) || !(args.end > args.start)) {
          return refused(
            "invalid",
            "Choose an end time after the start time.",
            "end",
            "Pass --end strictly greater than --start (epoch milliseconds).",
          );
        }
        const snap = await ops.readBoard();
        const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
        const sp = resolveSpace(args.space, snap, spaceCodes);
        if (!sp) return refused("not_found", "Space not found", "space", "Run spaces.list to inspect available space codes and IDs.");
        const conflict = spaceConflict(snap.holds, sp.id, args.start, args.end);
        const maxFreeHours = maxFreeHoursFrom(snap.holds, sp.id, ymdOf(args.start, snap.zone), args.start, snap.zone, 4);
        return {
          ok: true,
          data: {
            spaceId: sp.id,
            spaceCode: spaceCodes.get(sp.id) ?? shortCodeOfId(sp.id, spaceCodes),
            start: args.start,
            end: args.end,
            free: conflict === undefined,
            ...(conflict ? { conflictId: conflict.id, conflictTitle: conflict.title } : {}),
            maxFreeHours,
          },
        };
      },
    }),
    book: cmd({
      doc: "Submit a space booking (or screened booking request) for a time slot.",
      effect: "write",
      args: withInteraction(
        s.object({
          space: s.doc(s.text(256), "Space short code, slug, or ID"),
          start: s.doc(s.int(), "Start timestamp in epoch milliseconds"),
          end: s.doc(s.int(), "End timestamp in epoch milliseconds"),
          title: s.doc(s.string(HOLD_TITLE_MAX), "Booking purpose or title"),
          note: s.optional(s.doc(s.string(HOLD_NOTE_MAX), "Optional booking note")),
          attendees: s.optional(s.doc(s.int(), "Expected attendance, checked against capacity and included in the booking note")),
          tz: s.optional(s.doc(s.string(80), "Optional IANA timezone")),
          from: s.optional(s.doc(s.string(80), "Source app tag")),
          ref: s.optional(s.doc(s.string(256), "Optional related record reference")),
          answers: s.optional(s.doc(s.record({ is: (v): v is unknown => v !== undefined }), "Optional screening form answers")),
        }),
        {
          action: "book",
          choicesStyle: "slots",
          submitLabel: "Confirm Booking",
          declineLabel: "Booking Declined",
          lookup: {
            field: "space",
            command: "show",
            argument: "id",
            name: "space.name",
            id: "space.id",
            detail: "space.place",
            form: "screening",
            editable: true,
          },
          fields: {
            space: { control: "place", maxLength: 256, source: "venueOptions", countField: "attendees", localOnly: true },
            start: { control: "datetime" },
            end: { control: "datetime", after: "start" },
            title: { control: "text", maxLength: HOLD_TITLE_MAX },
            attendees: { control: "stepper", min: 1, label: "People" },
            note: { control: "textarea", maxLength: HOLD_NOTE_MAX },
            answers: { control: "form" },
          },
        },
      ),
      ret: s.object({
        key: s.string(),
        id: s.string(),
        code: s.string(),
        space: s.string(),
        start: s.int(),
        end: s.int(),
        title: s.string(),
        attendees: s.optional(s.int()),
        standing: s.optional(s.oneOf("wait", "ok", "no")),
      }),
      errs: {
        not_found: "Space not found.",
        forbidden: "This city has closed.",
        invalid: "Missing space, title, or invalid time range.",
        conflict: "This time slot is already booked.",
      },
      nextStep: "Check space availability with spaces.availability and retry spaces.book.",
      async run(args) {
        if (ops.isClosed?.()) return cityClosedError();
        if (!Number.isFinite(args.start) || !Number.isFinite(args.end) || !(args.end > args.start)) {
          return refused(
            "invalid",
            "Choose an end time after the start time.",
            "end",
            "Pass --end strictly greater than --start (epoch milliseconds).",
          );
        }
        if (args.title.trim() === "") {
          return refused("invalid", "Enter a purpose.", "title", "Pass a non-empty booking title in --title.");
        }
        const snap = await ops.readBoard();
        const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
        const sp = resolveSpace(args.space, snap, spaceCodes);
        if (!sp) return refused("not_found", "Space not found", "space", "Run spaces.list to inspect available space codes and IDs.");
        if (args.attendees !== undefined && (args.attendees < 1 || (sp.cap > 0 && args.attendees > sp.cap))) {
          return refused(
            "invalid",
            "Choose a group size within the room’s capacity.",
            "attendees",
            "Check the space capacity with spaces.show.",
          );
        }
        const note =
          args.attendees === undefined
            ? args.note
            : [args.note?.trim(), `Expected attendance: ${args.attendees}`].filter(Boolean).join("\n");
        if (note && note.length > HOLD_NOTE_MAX)
          return refused("invalid", "Shorten the booking note.", "note", "Leave room for the expected attendance in the booking note.");
        if (hasBookingConflict(snap, sp.id, args.start, args.end, submitting)) {
          return refused(
            "conflict",
            "This time slot is already booked.",
            "start",
            "Run spaces.availability to find an open time range and retry spaces.book.",
          );
        }
        const slot = { by: snap.me, space: sp.id, start: args.start, end: args.end };
        submitting.add(slot);
        try {
          const key = await ops.book({
            space: sp.id,
            start: args.start,
            end: args.end,
            title: args.title,
            ...(note !== undefined ? { note } : {}),
            ...(args.tz !== undefined ? { tz: args.tz } : {}),
            ...(args.from !== undefined ? { from: args.from } : {}),
            ...(args.ref !== undefined ? { ref: args.ref } : {}),
            ...(args.answers !== undefined ? { answers: args.answers } : {}),
          });
          const after = await ops.readBoard();
          const holdCodes = recordCodeMap(after.holds.map((h) => h.id));
          const hold = after.holds.find((h) => h.key === key && h.space === sp.id && h.by === after.me);
          const id = hold?.id ?? `${after.me}~${key}`;
          return {
            ok: true,
            data: {
              key,
              id,
              code: holdCodes.get(id) ?? shortCodeOfId(id, holdCodes),
              space: sp.id,
              start: Math.floor(args.start),
              end: Math.floor(args.end),
              title: args.title.trim().slice(0, HOLD_TITLE_MAX),
              ...(hold ? { standing: hold.standing } : {}),
              ...(args.attendees !== undefined ? { attendees: args.attendees } : {}),
            },
          };
        } finally {
          submitting.delete(slot);
        }
      },
    }),
    approve: cmd({
      doc: "Approve a pending space booking by short code, slug, or full hold ID (managers only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Booking short code, slug, or full hold ID"),
        city: s.optional(s.doc(s.string(128), "Optional city DID guard")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), decision: s.oneOf("approve", "decline") }),
      errs: {
        forbidden: "Only coordinators or curators can review.",
        not_found: "Booking not found.",
        conflict: "This time slot is already booked.",
      },
      nextStep: "Run spaces.list --standing wait to inspect pending bookings and verify reviewer role.",
      async run(args) {
        const snap = await ops.readBoard();
        const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
        const holdId = resolveHold(args.id, snap, holdCodes)?.id ?? args.id;
        const out = await ops.reviewHold({ city: args.city ?? snap.city?.id ?? "", holdId, decision: "approve" });
        if (!out.ok) return out;
        return {
          ok: true,
          data: { id: holdId, code: holdCodes.get(holdId) ?? shortCodeOfId(holdId, holdCodes), decision: "approve" as const },
        };
      },
    }),
    reject: cmd({
      doc: "Decline a pending space booking with an optional reason (managers only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Booking short code, slug, or full hold ID"),
        reason: s.optional(s.doc(s.string(REVIEW_WHY_MAX), "Optional reason for declining")),
        city: s.optional(s.doc(s.string(128), "Optional city DID guard")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        decision: s.oneOf("approve", "decline"),
        reason: s.optional(s.string()),
      }),
      errs: {
        forbidden: "Only coordinators or curators can review.",
        not_found: "Booking not found.",
      },
      nextStep: "Run spaces.list --standing wait to inspect pending bookings and verify reviewer role.",
      async run(args) {
        const snap = await ops.readBoard();
        const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
        const holdId = resolveHold(args.id, snap, holdCodes)?.id ?? args.id;
        const out = await ops.reviewHold({
          city: args.city ?? snap.city?.id ?? "",
          holdId,
          decision: "decline",
          ...(args.reason !== undefined ? { reason: args.reason } : {}),
        });
        if (!out.ok) return out;
        const cleanReason = args.reason?.trim();
        return {
          ok: true,
          data: {
            id: holdId,
            code: holdCodes.get(holdId) ?? shortCodeOfId(holdId, holdCodes),
            decision: "decline" as const,
            ...(cleanReason ? { reason: cleanReason } : {}),
          },
        };
      },
    }),
    cancel: cmd({
      doc: "Cancel your own booking or revoke a booking as a space manager.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(256), "Booking short code, slug, or full hold ID") }),
      ret: s.object({ id: s.string(), code: s.string(), canceled: s.boolean() }),
      errs: {
        not_found: "Booking not found.",
        forbidden: "You can only cancel your own bookings.",
      },
      nextStep: "Run spaces.list to verify the booking ID and ownership, then retry spaces.cancel.",
      async run({ id }) {
        if (ops.isClosed?.()) return cityClosedError();
        const snap = await ops.readBoard();
        const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
        const hold = resolveHold(id, snap, holdCodes);
        if (!hold) return refused("not_found", "Booking not found", "id", "Run spaces.list to inspect booking short codes and IDs.");
        const isOwner = snap.me !== "" && hold.by === snap.me && !hold.eventHold;
        if (!isOwner && !canManageSpaceOnBoard(snap, hold.space)) {
          return refused(
            "forbidden",
            "You can only cancel your own bookings.",
            undefined,
            "Sign in as the booking owner or a space manager before cancelling this booking.",
          );
        }
        await ops.cancelHold(hold.id);
        return { ok: true, data: { id: hold.id, code: holdCodes.get(hold.id) ?? shortCodeOfId(hold.id, holdCodes), canceled: true } };
      },
    }),
    checkIn: cmd({
      doc: "Check into a confirmed booking using a venue QR token or steward override.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Booking short code, slug, or full hold ID"),
        qrToken: s.optional(s.doc(s.string(256), "Venue QR token scanned at the space")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), checkedIn: s.boolean() }),
      errs: {
        not_found: "Booking or space not found.",
        forbidden: "This city has closed.",
        invalid: "Invalid check-in code. Scan the QR code at the room.",
      },
      nextStep: "Verify the booking ID and venue QR token, then retry spaces.checkIn.",
      async run(args) {
        if (ops.isClosed?.()) return cityClosedError();
        const snap = await ops.readBoard();
        const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
        const hold = resolveHold(args.id, snap, holdCodes);
        if (!hold) return refused("not_found", "Booking not found", "id", "Run spaces.list to inspect booking short codes and IDs.");
        const sp = snap.spaces.find((item) => item.id === hold.space);
        if (!sp) return refused("not_found", "Space not found", "id", "Run spaces.list to inspect available spaces.");
        if (args.qrToken !== undefined && args.qrToken.trim() !== "" && parseVenueQrToken(args.qrToken, sp.id) === null) {
          return refused(
            "invalid",
            "Invalid check-in code. Scan the QR code at the room.",
            "qrToken",
            "Scan or pass a valid venue QR token for this space and retry spaces.checkIn.",
          );
        }
        const res = await runCommand(async () => {
          await ops.checkInHold(hold.id, args.qrToken);
          return { id: hold.id, code: holdCodes.get(hold.id) ?? shortCodeOfId(hold.id, holdCodes), checkedIn: true };
        }, "Verify the booking ID and venue QR token, then retry spaces.checkIn.");
        if (!res.ok && res.error.messageKey.includes("Invalid check-in code")) {
          return refused(
            "invalid",
            res.error.messageKey,
            "qrToken",
            "Scan or pass a valid venue QR token for this space and retry spaces.checkIn.",
          );
        }
        return res;
      },
    }),
    saveSpace: cmd({
      doc: "Create or update a bookable city space (coordinators, curators, or space stewards).",
      effect: "write",
      args: s.object({
        id: s.optional(s.doc(s.string(256), "Existing space short code, slug, or ID when updating")),
        name: s.doc(s.string(SPACE_NAME_MAX), "Space display name"),
        place: s.optional(s.doc(s.string(SPACE_PLACE_MAX), "Location or floor description")),
        kind: s.doc(spaceKindSchema, "Space kind (public or room)"),
        category: s.optional(s.doc(spaceCategorySchema, "Optional space category")),
        cap: s.optional(s.doc(s.int(), "Seating or occupancy capacity")),
        hours: s.optional(s.doc(s.string(SPACE_HOURS_MAX), "Opening hours text")),
        rule: s.doc(spaceRuleSchema, "Booking rule (direct or review)"),
        about: s.optional(s.doc(s.string(SPACE_ABOUT_MAX), "Space description")),
        exhibition: s.optional(s.doc(s.string(SPACE_EXHIBITION_MAX), "Exhibition or usage notes")),
        highlights: s.optional(s.doc(s.array(s.string(SPACE_HIGHLIGHT_MAX), 8), "Space highlights")),
        photos: s.optional(s.doc(s.array(photoInputSchema, 8), "Uploaded space photo descriptors")),
        graceMin: s.optional(s.doc(s.int(), "Check-in grace period in minutes")),
        cooldownDays: s.optional(s.doc(s.int(), "No-show cooldown duration in days")),
        maxHours: s.optional(s.doc(s.int(), "Maximum instant booking hours")),
        reviewMaxHours: s.optional(s.doc(s.int(), "Maximum reviewed booking hours")),
        access: s.optional(s.doc(accessSpecSchema, "Optional booking access policy")),
        stewardBadge: s.optional(s.doc(s.string(80), "Steward role slug, or an empty string to clear delegation")),
        stewardPermission: s.optional(s.doc(s.string(MAX_ROLE_PERMISSION_LENGTH), "Steward permission name instead of a role slug")),
        screenForm: s.optional(s.doc(s.string(SPACE_SCREEN_FORM_MAX), "Optional screening form ID")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), name: s.string() }),
      errs: {
        forbidden: "Only coordinators or curators can manage spaces.",
        invalid: "Enter a space name.",
      },
      nextStep: "Verify manager permissions and space details, then retry spaces.saveSpace.",
      async run(args) {
        if (ops.isClosed?.()) return cityClosedError();
        const snap = await ops.readBoard();
        const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
        const existing = args.id !== undefined && args.id.trim() !== "" ? resolveSpace(args.id, snap, spaceCodes) : undefined;
        const allowed = existing ? canManageSpaceOnBoard(snap, existing.id) : snap.canManageCity === true;
        const changesStewards = args.stewardBadge !== undefined || args.stewardPermission !== undefined;
        if (!allowed || (changesStewards && !snap.canManageCity)) {
          return forbiddenManageSpaces("Sign in with a coordinator, curator, or space steward identity before managing spaces.");
        }
        if (args.name.trim() === "") {
          return refused("invalid", "Enter a space name.", "name", "Pass a non-empty space name in --name.");
        }
        if (args.stewardPermission !== undefined && (args.stewardBadge !== undefined || !isRolePermission(args.stewardPermission))) {
          return refused(
            "invalid",
            "Choose a role or permission.",
            "stewardPermission",
            "Use one permission name from spaces.list and omit --stewardBadge.",
          );
        }
        if (args.stewardBadge && !isCohortAtomId(`badge:${args.stewardBadge.trim()}`)) {
          return refused(
            "invalid",
            "Choose a role or permission.",
            "stewardBadge",
            "Use a role slug from spaces.list or an empty string to clear delegation.",
          );
        }
        const needAny = args.access?.needAny ?? [];
        if (
          !needAny.every(isCohortAtomId) ||
          (needAny.length > 0 && (args.access?.baseGroup === "cohort" || args.access?.baseGroup === "none"))
        ) {
          return refused(
            "invalid",
            "Choose a booking requirement.",
            "access",
            "Use valid credentials with the member, resident, or officer group.",
          );
        }
        const resolvedId = existing?.id ?? (args.id !== undefined && args.id.trim() !== "" ? args.id.trim() : undefined);
        const key = await ops.saveSpace({
          ...(resolvedId !== undefined ? { id: resolvedId } : {}),
          name: args.name,
          ...(args.place !== undefined ? { place: args.place } : {}),
          kind: args.kind,
          ...(args.category !== undefined ? { category: args.category } : {}),
          ...(args.cap !== undefined ? { cap: args.cap } : {}),
          ...(args.hours !== undefined ? { hours: args.hours } : {}),
          rule: args.rule,
          ...(args.about !== undefined ? { about: args.about } : {}),
          ...(args.exhibition !== undefined ? { exhibition: args.exhibition } : {}),
          ...(args.highlights !== undefined ? { highlights: args.highlights } : {}),
          ...(args.photos !== undefined ? { photos: args.photos } : {}),
          ...(args.graceMin !== undefined ? { graceMin: args.graceMin } : {}),
          ...(args.cooldownDays !== undefined ? { cooldownDays: args.cooldownDays } : {}),
          ...(args.maxHours !== undefined ? { maxHours: args.maxHours } : {}),
          ...(args.reviewMaxHours !== undefined ? { reviewMaxHours: args.reviewMaxHours } : {}),
          ...(args.access ? { access: { ...args.access, needAny } } : {}),
          ...(args.stewardBadge !== undefined ? { stewardBadge: args.stewardBadge } : {}),
          ...(args.stewardPermission !== undefined ? { stewardPermission: args.stewardPermission } : {}),
          ...(args.screenForm !== undefined ? { screenForm: args.screenForm } : {}),
        });
        const after = await ops.readBoard();
        const afterCodes = recordCodeMap(after.spaces.map((sp) => sp.id));
        return {
          ok: true,
          data: {
            id: key,
            code: afterCodes.get(key) ?? shortCodeOfId(key, afterCodes),
            name: args.name.trim().slice(0, SPACE_NAME_MAX),
          },
        };
      },
    }),
    removeSpace: cmd({
      doc: "Deactivate a space by short code, slug, or ID (coordinators/curators only).",
      effect: "write",
      args: s.object({ id: s.doc(s.text(256), "Space short code, slug, or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), removed: s.boolean() }),
      errs: {
        forbidden: "Only coordinators or curators can manage spaces.",
        not_found: "Space not found.",
      },
      nextStep: "Run spaces.list to verify space ID and manager permissions, then retry spaces.removeSpace.",
      async run({ id }) {
        if (ops.isClosed?.()) return cityClosedError();
        const snap = await ops.readBoard();
        if (snap.canManageCity !== true) {
          return forbiddenManageSpaces("Sign in with a coordinator or curator identity before removing spaces.");
        }
        const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
        const existing = resolveSpace(id, snap, spaceCodes);
        if (!existing) return refused("not_found", "Space not found", "id", "Run spaces.list to inspect space short codes and IDs.");
        await ops.removeSpace(existing.id);
        return {
          ok: true,
          data: { id: existing.id, code: spaceCodes.get(existing.id) ?? shortCodeOfId(existing.id, spaceCodes), removed: true },
        };
      },
    }),
    uploadPhoto: cmd({
      doc: "Store a space image into device/city file storage and return its CID descriptor.",
      effect: "write",
      args: withInteraction(
        s.object({
          bytes: s.doc(s.bytes(4_000_000), "Image file bytes"),
          type: s.doc(s.text(120), "Image MIME type"),
          caption: s.optional(s.doc(s.string(120), "Optional photo caption")),
        }),
        {
          action: "upload",
          submitLabel: "Upload Image",
          fields: { bytes: { control: "file", typeField: "type", accept: "image/*", maxBytes: 4_000_000 } },
        },
      ),
      ret: s.object({ cid: s.string(), mime: s.string(), size: s.int(), caption: s.optional(s.string()) }),
      errs: { unavailable: "Photo storage isn’t available on this device." },
      nextStep: "Ensure file storage is enabled and image is under 4 MB, then retry spaces.uploadPhoto.",
      async run(args) {
        if (ops.hasFiles && !ops.hasFiles()) {
          return refused(
            "unavailable",
            "Photo storage isn’t available on this device.",
            undefined,
            "Enable device file storage before running spaces.uploadPhoto.",
          );
        }
        if (!/^image\/[a-zA-Z0-9.+_-]+$/.test(args.type) || !args.bytes.byteLength) {
          return refused("invalid", "Images only", "bytes", "Choose a non-empty image and its matching media type.");
        }
        const draft = await ops.uploadPhoto({
          bytes: args.bytes,
          type: args.type,
          ...(args.caption !== undefined ? { caption: args.caption } : {}),
        });
        return {
          ok: true,
          data: { cid: draft.cid, mime: draft.mime, size: draft.size, ...(draft.caption !== undefined ? { caption: draft.caption } : {}) },
        };
      },
    }),
    venueQr: cmd({
      doc: "Generate or retrieve the venue check-in QR token for a space (managers only).",
      effect: "write",
      args: s.object({ space: s.doc(s.text(256), "Space short code, slug, or ID") }),
      ret: s.object({ spaceId: s.string(), spaceCode: s.string(), token: s.string() }),
      errs: {
        forbidden: "Only coordinators, curators, or space stewards can retrieve venue QR tokens.",
        not_found: "Space not found.",
        conflict: "Turn on check-in for this space first.",
      },
      nextStep: "Enable check-in grace minutes on the space first, then retry spaces.venueQr.",
      async run({ space }) {
        const snap = await ops.readBoard();
        const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
        const sp = resolveSpace(space, snap, spaceCodes);
        if (!sp) {
          if (!snap.canManage) {
            return forbiddenManageSpaces("Sign in with a coordinator, curator, or space steward identity before fetching venue QR tokens.");
          }
          return refused("not_found", "Space not found", "space", "Run spaces.list to inspect space short codes and IDs.");
        }
        if (!canManageSpaceOnBoard(snap, sp.id)) {
          return forbiddenManageSpaces("Sign in with a coordinator, curator, or space steward identity before fetching venue QR tokens.");
        }
        if (!sp.graceMin || !sp.checkinPub) {
          return refused(
            "conflict",
            "Turn on check-in for this space first.",
            undefined,
            "Enable check-in grace minutes via spaces.saveSpace --graceMin, then retry spaces.venueQr.",
          );
        }
        const token = await ops.venueQrToken(sp.id);
        return { ok: true, data: { spaceId: sp.id, spaceCode: spaceCodes.get(sp.id) ?? shortCodeOfId(sp.id, spaceCodes), token } };
      },
    }),
    saveBadge: cmd({
      doc: "Create or update a space role badge (coordinators/curators only).",
      effect: "write",
      args: s.object({
        slug: s.optional(s.doc(s.string(80), "Optional stable badge slug")),
        title: s.doc(s.string(BADGE_TITLE_MAX), "Role display title"),
        about: s.optional(s.doc(s.string(BADGE_ABOUT_MAX), "Role description")),
        issuerBadge: s.optional(s.doc(s.string(80), "Optional delegated issuer badge slug")),
      }),
      ret: s.object({ slug: s.string(), title: s.string() }),
      errs: {
        forbidden: "Only coordinators or curators can manage spaces.",
        invalid: "Enter a role name.",
      },
      nextStep: "Verify coordinator/curator permissions and retry spaces.saveBadge.",
      async run(args) {
        if (ops.isClosed?.()) return cityClosedError();
        const snap = await ops.readBoard();
        if (snap.canManageCity !== true) {
          return forbiddenManageSpaces("Sign in with a coordinator or curator identity before managing role badges.");
        }
        if (args.title.trim() === "") {
          return refused("invalid", "Enter a role name.", "title", "Pass a non-empty role title in --title.");
        }
        if (args.slug !== undefined && !isCohortAtomId(`badge:${args.slug.trim()}`)) {
          return refused("invalid", "Enter a role name.", "slug", "Use 1–64 lowercase letters, digits and hyphens or omit --slug.");
        }
        const slug = await ops.saveBadge({
          ...(args.slug !== undefined ? { slug: args.slug } : {}),
          title: args.title,
          ...(args.about !== undefined ? { about: args.about } : {}),
          ...(args.issuerBadge !== undefined ? { issuerBadge: args.issuerBadge } : {}),
        });
        return { ok: true, data: { slug, title: args.title.trim().slice(0, BADGE_TITLE_MAX) } };
      },
    }),
    grantBadge: cmd({
      doc: "Grant a space role badge to a resident by DID or short identifier.",
      effect: "write",
      args: s.object({
        badge: s.doc(s.text(80), "Badge slug"),
        subject: s.doc(s.text(256), "Resident DID or @handle"),
        note: s.optional(s.doc(s.string(BADGE_NOTE_MAX), "Optional grant note")),
        expiresAt: s.optional(s.doc(s.int(), "Optional expiration timestamp in epoch ms")),
      }),
      ret: s.object({ badge: s.string(), subject: s.string(), active: s.boolean() }),
      errs: {
        forbidden: "You don’t have permission to grant this role.",
        not_found: "Role not found.",
        invalid: "Select a resident.",
      },
      nextStep: "Run spaces.list to inspect badge slugs and retry spaces.grantBadge.",
      async run(args) {
        const target = await resolveBadgeTarget(ops, args.badge, args.subject, "granting");
        if ("error" in target) return target.error;
        await ops.grantBadge({
          badge: args.badge,
          subject: target.subject,
          ...(args.note !== undefined ? { note: args.note } : {}),
          ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt } : {}),
        });
        return { ok: true, data: { badge: args.badge, subject: target.subject, active: true } };
      },
    }),
    revokeBadge: cmd({
      doc: "Revoke a space role badge from a resident.",
      effect: "write",
      args: s.object({
        badge: s.doc(s.text(80), "Badge slug"),
        subject: s.doc(s.text(256), "Resident DID or @handle"),
      }),
      ret: s.object({ badge: s.string(), subject: s.string(), active: s.boolean() }),
      errs: {
        forbidden: "You don’t have permission to grant this role.",
        not_found: "Role not found.",
        invalid: "Select a resident.",
      },
      nextStep: "Run spaces.list to inspect badge holders and retry spaces.revokeBadge.",
      async run(args) {
        const target = await resolveBadgeTarget(ops, args.badge, args.subject, "revoking");
        if ("error" in target) return target.error;
        await ops.revokeBadge(args.badge, target.subject);
        return { ok: true, data: { badge: args.badge, subject: target.subject, active: false } };
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type SpacesCommands = ReturnType<typeof spacesCommands>;
