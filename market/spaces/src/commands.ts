import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CityHold,
  type CitySpace,
  type CohortAtomId,
  canIssueBadge,
  defineCommands,
  firstFreeSlotStart,
  maxFreeHoursFrom,
  parseVenueQrToken,
  recordCodeMap,
  resolvePersonSlug,
  resolveRecordSlug,
  type SimpleAccessSpec,
  type SpaceCategory,
  type SpaceKind,
  type SpaceRule,
  s,
  shortCodeOfId,
  spaceCategoryOf,
  spaceConflict,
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

interface SpaceItemSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly place: string;
  readonly kind: SpaceKind;
  readonly category: SpaceCategory;
  readonly cap: number;
  readonly hours: string;
  readonly rule: SpaceRule;
  readonly about: string;
  readonly canBookInstant: boolean;
  readonly canBookOpen: boolean;
  readonly canManage: boolean;
  readonly graceMin?: number;
  readonly maxHours?: number;
  readonly reviewMaxHours?: number;
  readonly screenForm?: string;
  readonly pending: boolean;
}

interface HoldItemSummary {
  readonly id: string;
  readonly code: string;
  readonly key: string;
  readonly space: string;
  readonly spaceCode: string;
  readonly spaceName: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly title: string;
  readonly note?: string;
  readonly by: string;
  readonly standing: "ok" | "wait" | "no";
  readonly why: string;
  readonly eventHold: boolean;
  readonly checkedIn: boolean;
  readonly pending: boolean;
}

interface BadgeSummary {
  readonly slug: string;
  readonly title: string;
  readonly about: string;
  readonly holders: readonly string[];
}

interface SpacesListOutput {
  readonly city?: { readonly id: string; readonly name: string };
  readonly me: string;
  readonly canManage: boolean;
  readonly spaces: readonly SpaceItemSummary[];
  readonly holds: readonly HoldItemSummary[];
  readonly badges: readonly BadgeSummary[];
}

interface SpacesShowOutput {
  readonly kind: "space" | "hold";
  readonly id: string;
  readonly code: string;
  readonly space?: SpaceItemSummary;
  readonly hold?: HoldItemSummary;
  readonly holds: readonly HoldItemSummary[];
  readonly nextFreeStart?: number;
}

interface SpacesAvailabilityOutput {
  readonly spaceId: string;
  readonly spaceCode: string;
  readonly start: number;
  readonly end: number;
  readonly free: boolean;
  readonly conflictId?: string;
  readonly conflictTitle?: string;
  readonly maxFreeHours: number;
}

interface SpacesBookOutput {
  readonly key: string;
  readonly id: string;
  readonly code: string;
  readonly space: string;
  readonly start: number;
  readonly end: number;
  readonly title: string;
}

interface SpacesReviewOutput {
  readonly id: string;
  readonly code: string;
  readonly decision: "approve" | "decline";
  readonly reason?: string;
}

interface SpacesCancelOutput {
  readonly id: string;
  readonly code: string;
  readonly canceled: boolean;
}

interface SpacesCheckInOutput {
  readonly id: string;
  readonly code: string;
  readonly checkedIn: boolean;
}

interface SpacesSaveSpaceOutput {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

interface SpacesRemoveSpaceOutput {
  readonly id: string;
  readonly code: string;
  readonly removed: boolean;
}

interface SpacesUploadPhotoOutput {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly caption?: string;
}

interface SpacesVenueQrOutput {
  readonly spaceId: string;
  readonly spaceCode: string;
  readonly token: string;
}

interface SpacesSaveBadgeOutput {
  readonly slug: string;
  readonly title: string;
}

interface SpacesBadgeGrantOutput {
  readonly badge: string;
  readonly subject: string;
  readonly active: boolean;
}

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
const spaceRuleSchema = s.oneOf("direct", "review");

const photoInputSchema = s.object({
  cid: s.text(256),
  mime: s.text(120),
  size: s.int(),
  caption: s.optional(s.string(120)),
});

const accessSpecSchema = s.object({
  baseGroup: s.oneOf("member", "resident", "officer", "cohort", "none"),
  needAny: s.array(s.string(120), 32),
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
  holders: s.array(s.string()),
});

interface SpacesCommandArgs {
  readonly list: {
    readonly category?: SpaceCategory;
    readonly kind?: SpaceKind;
    readonly q?: string;
    readonly standing?: "ok" | "wait" | "no";
    readonly space?: string;
    readonly includeHolds?: boolean;
    readonly limit?: number;
  };
  readonly show: {
    readonly id: string;
  };
  readonly availability: {
    readonly space: string;
    readonly start: number;
    readonly end: number;
  };
  readonly book: {
    readonly space: string;
    readonly start: number;
    readonly end: number;
    readonly title: string;
    readonly note?: string;
    readonly tz?: string;
    readonly from?: string;
    readonly ref?: string;
    readonly answers?: Readonly<Record<string, unknown>>;
  };
  readonly approve: {
    readonly id: string;
    readonly city?: string;
  };
  readonly reject: {
    readonly id: string;
    readonly reason?: string;
    readonly city?: string;
  };
  readonly cancel: {
    readonly id: string;
  };
  readonly checkIn: {
    readonly id: string;
    readonly qrToken?: string;
  };
  readonly saveSpace: {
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
    readonly access?: {
      readonly baseGroup: SimpleAccessSpec["baseGroup"];
      readonly needAny: readonly string[];
      readonly pauseCooldown: boolean;
      readonly cohortRef?: string;
    };
    readonly stewardBadge?: string;
    readonly screenForm?: string;
  };
  readonly removeSpace: {
    readonly id: string;
  };
  readonly uploadPhoto: {
    readonly bytes: Uint8Array;
    readonly type: string;
    readonly caption?: string;
  };
  readonly venueQr: {
    readonly space: string;
  };
  readonly saveBadge: {
    readonly slug?: string;
    readonly title: string;
    readonly about?: string;
    readonly issuerBadge?: string;
  };
  readonly grantBadge: {
    readonly badge: string;
    readonly subject: string;
    readonly note?: string;
    readonly expiresAt?: number;
  };
  readonly revokeBadge: {
    readonly badge: string;
    readonly subject: string;
  };
}

interface SpacesCommandRet {
  readonly list: SpacesListOutput;
  readonly show: SpacesShowOutput;
  readonly availability: SpacesAvailabilityOutput;
  readonly book: SpacesBookOutput;
  readonly approve: SpacesReviewOutput;
  readonly reject: SpacesReviewOutput;
  readonly cancel: SpacesCancelOutput;
  readonly checkIn: SpacesCheckInOutput;
  readonly saveSpace: SpacesSaveSpaceOutput;
  readonly removeSpace: SpacesRemoveSpaceOutput;
  readonly uploadPhoto: SpacesUploadPhotoOutput;
  readonly venueQr: SpacesVenueQrOutput;
  readonly saveBadge: SpacesSaveBadgeOutput;
  readonly grantBadge: SpacesBadgeGrantOutput;
  readonly revokeBadge: SpacesBadgeGrantOutput;
}

function refusedOutcome(code: ActionErrorCode, messageKey: string, nextStep: string, field?: string): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code,
      retryable: false,
      messageKey,
      nextStep,
      ...(field !== undefined ? { field } : {}),
    },
  };
}

function cityClosedError(): ActionOutcome<never> {
  return refusedOutcome(
    "forbidden",
    "This city has closed. You can no longer change bookings.",
    "Switch to an active city before modifying spaces or bookings.",
  );
}

function canManageSpaceOnBoard(snap: SpacesBoard, spaceId: string): boolean {
  return snap.accessBySpace?.get(spaceId)?.canManage === true || snap.canManageCity === true;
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

function isAtomId(raw: string): raw is CohortAtomId {
  return (
    raw === "city:member" ||
    raw === "city:resident" ||
    raw === "city:coordinator" ||
    raw === "city:curator" ||
    raw === "city:inviter" ||
    raw === "fact:spaces:cooldown" ||
    raw.startsWith("badge:")
  );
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
  const hit = resolveRecordSlug(
    trimmed,
    board.holds,
    (h) => h.id,
    (h) => h.title,
    codes,
  );
  if (hit) return hit;
  return board.holds.find((h) => h.key === trimmed);
}

function serializeSpace(sp: CitySpace, board: SpacesBoard, codes: ReadonlyMap<string, string>): SpaceItemSummary {
  const access = board.accessBySpace?.get(sp.id);
  const code = codes.get(sp.id) ?? shortCodeOfId(sp.id, codes);
  return {
    id: sp.id,
    code,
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
): HoldItemSummary {
  const sp = spaceById.get(h.space);
  const code = holdCodes.get(h.id) ?? shortCodeOfId(h.id, holdCodes);
  const spaceCode = spaceCodes.get(h.space) ?? shortCodeOfId(h.space, spaceCodes);
  return {
    id: h.id,
    code,
    key: h.key,
    space: h.space,
    spaceCode,
    spaceName: sp?.name ?? h.space,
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

export function spacesCommands(ops: SpacesCommandOps) {
  return defineCommands<SpacesCommandArgs, SpacesCommandRet>({
    list: {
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
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        me: s.string(),
        canManage: s.boolean(),
        spaces: s.array(spaceSummarySchema),
        holds: s.array(holdSummarySchema),
        badges: s.array(badgeSummarySchema),
      }),
      async run(args): Promise<ActionOutcome<SpacesListOutput>> {
        try {
          const snap = await ops.readBoard();
          const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
          const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
          const spaceById = new Map(snap.spaces.map((sp) => [sp.id, sp]));
          let spaces = [...snap.spaces];
          if (args.category !== undefined) {
            spaces = spaces.filter((sp) => spaceCategoryOf(sp) === args.category);
          }
          if (args.kind !== undefined) {
            spaces = spaces.filter((sp) => sp.kind === args.kind);
          }
          const needle = args.q?.trim().toLowerCase() ?? "";
          if (needle !== "") {
            spaces = spaces.filter(
              (sp) =>
                sp.name.toLowerCase().includes(needle) ||
                sp.place.toLowerCase().includes(needle) ||
                sp.about.toLowerCase().includes(needle),
            );
          }
          let holds = args.includeHolds === false ? [] : [...snap.holds];
          if (args.space !== undefined && args.space.trim() !== "") {
            const target = resolveSpace(args.space, snap, spaceCodes);
            holds = target ? holds.filter((h) => h.space === target.id) : [];
          }
          if (args.standing !== undefined) {
            holds = holds.filter((h) => h.standing === args.standing);
          }
          if (needle !== "") {
            holds = holds.filter((h) => {
              const spName = spaceById.get(h.space)?.name ?? "";
              return h.title.toLowerCase().includes(needle) || spName.toLowerCase().includes(needle);
            });
          }
          if (args.limit !== undefined) {
            const lim = Math.max(0, Math.trunc(args.limit));
            spaces = spaces.slice(0, lim);
            holds = holds.slice(0, lim);
          }
          const badges: BadgeSummary[] = (snap.cohorts?.badges ?? []).map((b) => {
            const atom = `badge:${b.slug}`;
            const holders: string[] = [];
            for (const [did, atoms] of snap.cohorts?.atomsByPerson ?? []) {
              if (atoms.has(atom)) holders.push(did);
            }
            return {
              slug: b.slug,
              title: b.title,
              about: b.about ?? "",
              holders,
            };
          });
          return {
            ok: true,
            data: {
              ...(snap.city ? { city: snap.city } : {}),
              me: snap.me,
              canManage: snap.canManage,
              spaces: spaces.map((sp) => serializeSpace(sp, snap, spaceCodes)),
              holds: holds.map((h) => serializeHold(h, spaceById, spaceCodes, holdCodes)),
              badges,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry spaces.list.");
        }
      },
    },
    show: {
      doc: "Inspect a space or booking by short code, slug, or ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Space or booking short code, slug, or ID"),
      }),
      ret: s.object({
        kind: s.oneOf("space", "hold"),
        id: s.string(),
        code: s.string(),
        space: s.optional(spaceSummarySchema),
        hold: s.optional(holdSummarySchema),
        holds: s.array(holdSummarySchema),
        nextFreeStart: s.optional(s.int()),
      }),
      errs: {
        not_found: "No space or booking matches the given code or ID.",
      },
      async run({ id }): Promise<ActionOutcome<SpacesShowOutput>> {
        try {
          const snap = await ops.readBoard();
          const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
          const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
          const spaceById = new Map(snap.spaces.map((sp) => [sp.id, sp]));
          const sp = resolveSpace(id, snap, spaceCodes);
          if (sp) {
            const spHolds = snap.holds.filter((h) => h.space === sp.id);
            const todayYmd = ymdOf(snap.todayFrom, snap.zone);
            const nextFreeSlot = firstFreeSlotStart(spHolds, sp.id, todayYmd, snap.zone, snap.now);
            return {
              ok: true,
              data: {
                kind: "space",
                id: sp.id,
                code: spaceCodes.get(sp.id) ?? shortCodeOfId(sp.id, spaceCodes),
                space: serializeSpace(sp, snap, spaceCodes),
                holds: spHolds.map((h) => serializeHold(h, spaceById, spaceCodes, holdCodes)),
                ...(nextFreeSlot ? { nextFreeStart: nextFreeSlot.startMs } : {}),
              },
            };
          }
          const hold = resolveHold(id, snap, holdCodes);
          if (hold) {
            const holdSpace = spaceById.get(hold.space);
            return {
              ok: true,
              data: {
                kind: "hold",
                id: hold.id,
                code: holdCodes.get(hold.id) ?? shortCodeOfId(hold.id, holdCodes),
                ...(holdSpace ? { space: serializeSpace(holdSpace, snap, spaceCodes) } : {}),
                hold: serializeHold(hold, spaceById, spaceCodes, holdCodes),
                holds: [],
              },
            };
          }
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "id",
              retryable: false,
              messageKey: "Space or booking not found.",
              nextStep: "Run spaces.list to inspect space and booking short codes.",
            },
          };
        } catch (err) {
          return fail(err, "Run spaces.list to inspect valid IDs and retry spaces.show.");
        }
      },
    },
    availability: {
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
      async run(args): Promise<ActionOutcome<SpacesAvailabilityOutput>> {
        if (!Number.isFinite(args.start) || !Number.isFinite(args.end) || !(args.end > args.start)) {
          return refusedOutcome(
            "invalid",
            "Choose an end time after the start time.",
            "Pass --end strictly greater than --start (epoch milliseconds).",
            "end",
          );
        }
        try {
          const snap = await ops.readBoard();
          const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
          const sp = resolveSpace(args.space, snap, spaceCodes);
          if (!sp) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "space",
                retryable: false,
                messageKey: "Space not found",
                nextStep: "Run spaces.list to inspect available space codes and IDs.",
              },
            };
          }
          const conflict = spaceConflict(snap.holds, sp.id, args.start, args.end);
          const dayYmd = ymdOf(args.start, snap.zone);
          const maxFree = maxFreeHoursFrom(snap.holds, sp.id, dayYmd, args.start, snap.zone, 4);
          return {
            ok: true,
            data: {
              spaceId: sp.id,
              spaceCode: spaceCodes.get(sp.id) ?? shortCodeOfId(sp.id, spaceCodes),
              start: args.start,
              end: args.end,
              free: conflict === undefined,
              ...(conflict ? { conflictId: conflict.id, conflictTitle: conflict.title } : {}),
              maxFreeHours: maxFree,
            },
          };
        } catch (err) {
          return fail(err, "Check space ID via spaces.list and retry spaces.availability.");
        }
      },
    },
    book: {
      doc: "Submit a space booking (or screened booking request) for a time slot.",
      effect: "write",
      args: s.object({
        space: s.doc(s.text(256), "Space short code, slug, or ID"),
        start: s.doc(s.int(), "Start timestamp in epoch milliseconds"),
        end: s.doc(s.int(), "End timestamp in epoch milliseconds"),
        title: s.doc(s.string(HOLD_TITLE_MAX), "Booking purpose or title"),
        note: s.optional(s.doc(s.string(HOLD_NOTE_MAX), "Optional booking note")),
        tz: s.optional(s.doc(s.string(80), "Optional IANA timezone")),
        from: s.optional(s.doc(s.string(80), "Source app tag")),
        ref: s.optional(s.doc(s.string(256), "Optional related record reference")),
        answers: s.optional(s.doc(s.record({ is: (v): v is unknown => v !== undefined }), "Optional screening form answers")),
      }),
      ret: s.object({
        key: s.string(),
        id: s.string(),
        code: s.string(),
        space: s.string(),
        start: s.int(),
        end: s.int(),
        title: s.string(),
      }),
      errs: {
        not_found: "Space not found.",
        forbidden: "This city has closed.",
        invalid: "Missing space, title, or invalid time range.",
        conflict: "This time slot is already booked.",
      },
      async run(args): Promise<ActionOutcome<SpacesBookOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        if (!Number.isFinite(args.start) || !Number.isFinite(args.end) || !(args.end > args.start)) {
          return refusedOutcome(
            "invalid",
            "Choose an end time after the start time.",
            "Pass --end strictly greater than --start (epoch milliseconds).",
            "end",
          );
        }
        if (args.title.trim() === "") {
          return refusedOutcome("invalid", "Enter a purpose.", "Pass a non-empty booking title in --title.", "title");
        }
        try {
          const snap = await ops.readBoard();
          const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
          const sp = resolveSpace(args.space, snap, spaceCodes);
          if (!sp) {
            return refusedOutcome("not_found", "Space not found", "Run spaces.list to inspect available space codes and IDs.", "space");
          }
          if (spaceConflict(snap.holds, sp.id, args.start, args.end)) {
            return refusedOutcome(
              "conflict",
              "This time slot is already booked.",
              "Run spaces.availability to find an open time range and retry spaces.book.",
            );
          }
          const resolvedSpace = sp.id;
          const key = await ops.book({
            space: resolvedSpace,
            start: args.start,
            end: args.end,
            title: args.title,
            ...(args.note !== undefined ? { note: args.note } : {}),
            ...(args.tz !== undefined ? { tz: args.tz } : {}),
            ...(args.from !== undefined ? { from: args.from } : {}),
            ...(args.ref !== undefined ? { ref: args.ref } : {}),
            ...(args.answers !== undefined ? { answers: args.answers } : {}),
          });
          const after = await ops.readBoard();
          const holdCodes = recordCodeMap(after.holds.map((h) => h.id));
          const created = after.holds.find((h) => h.key === key && h.space === resolvedSpace);
          const id = created?.id ?? `${after.me}~${key}`;
          return {
            ok: true,
            data: {
              key,
              id,
              code: holdCodes.get(id) ?? shortCodeOfId(id, holdCodes),
              space: resolvedSpace,
              start: Math.floor(args.start),
              end: Math.floor(args.end),
              title: args.title.trim().slice(0, HOLD_TITLE_MAX),
            },
          };
        } catch (err) {
          return fail(err, "Check space availability with spaces.availability and retry spaces.book.");
        }
      },
    },
    approve: {
      doc: "Approve a pending space booking by short code, slug, or full hold ID (managers only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Booking short code, slug, or full hold ID"),
        city: s.optional(s.doc(s.string(128), "Optional city DID guard")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        decision: s.oneOf("approve", "decline"),
      }),
      errs: {
        forbidden: "Only coordinators or curators can review.",
        not_found: "Booking not found.",
        conflict: "This time slot is already booked.",
      },
      async run(args): Promise<ActionOutcome<SpacesReviewOutput>> {
        try {
          const snap = await ops.readBoard();
          const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
          const hold = resolveHold(args.id, snap, holdCodes);
          const holdId = hold?.id ?? args.id;
          const city = args.city ?? snap.city?.id ?? "";
          const out = await ops.reviewHold({ city, holdId, decision: "approve" });
          if (!out.ok) {
            return {
              ok: false,
              error: {
                ...out.error,
                nextStep: out.error.nextStep ?? "Run spaces.list --standing wait to inspect pending bookings and verify reviewer role.",
              },
            };
          }
          return {
            ok: true,
            data: {
              id: holdId,
              code: holdCodes.get(holdId) ?? shortCodeOfId(holdId, holdCodes),
              decision: "approve",
            },
          };
        } catch (err) {
          return fail(err, "Run spaces.list --standing wait to check pending bookings and retry spaces.approve.");
        }
      },
    },
    reject: {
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
      async run(args): Promise<ActionOutcome<SpacesReviewOutput>> {
        try {
          const snap = await ops.readBoard();
          const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
          const hold = resolveHold(args.id, snap, holdCodes);
          const holdId = hold?.id ?? args.id;
          const city = args.city ?? snap.city?.id ?? "";
          const out = await ops.reviewHold({
            city,
            holdId,
            decision: "decline",
            ...(args.reason !== undefined ? { reason: args.reason } : {}),
          });
          if (!out.ok) {
            return {
              ok: false,
              error: {
                ...out.error,
                nextStep: out.error.nextStep ?? "Run spaces.list --standing wait to inspect pending bookings and verify reviewer role.",
              },
            };
          }
          const cleanReason = args.reason?.trim();
          return {
            ok: true,
            data: {
              id: holdId,
              code: holdCodes.get(holdId) ?? shortCodeOfId(holdId, holdCodes),
              decision: "decline",
              ...(cleanReason ? { reason: cleanReason } : {}),
            },
          };
        } catch (err) {
          return fail(err, "Run spaces.list --standing wait to check pending bookings and retry spaces.reject.");
        }
      },
    },
    cancel: {
      doc: "Cancel your own booking or revoke a booking as a space manager.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Booking short code, slug, or full hold ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        canceled: s.boolean(),
      }),
      errs: {
        not_found: "Booking not found.",
        forbidden: "You can only cancel your own bookings.",
      },
      async run({ id }): Promise<ActionOutcome<SpacesCancelOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        try {
          const snap = await ops.readBoard();
          const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
          const hold = resolveHold(id, snap, holdCodes);
          if (!hold) {
            return refusedOutcome("not_found", "Booking not found", "Run spaces.list to inspect booking short codes and IDs.", "id");
          }
          const isOwner = snap.me !== "" && hold.by === snap.me && !hold.eventHold;
          if (!isOwner && !canManageSpaceOnBoard(snap, hold.space)) {
            return refusedOutcome(
              "forbidden",
              "You can only cancel your own bookings.",
              "Sign in as the booking owner or a space manager before cancelling this booking.",
            );
          }
          await ops.cancelHold(hold.id);
          return {
            ok: true,
            data: {
              id: hold.id,
              code: holdCodes.get(hold.id) ?? shortCodeOfId(hold.id, holdCodes),
              canceled: true,
            },
          };
        } catch (err) {
          return fail(err, "Run spaces.list to verify the booking ID and ownership, then retry spaces.cancel.");
        }
      },
    },
    checkIn: {
      doc: "Check into a confirmed booking using a venue QR token or steward override.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Booking short code, slug, or full hold ID"),
        qrToken: s.optional(s.doc(s.string(256), "Venue QR token scanned at the space")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        checkedIn: s.boolean(),
      }),
      errs: {
        not_found: "Booking or space not found.",
        forbidden: "This city has closed.",
        invalid: "Invalid check-in code. Scan the QR code at the room.",
      },
      async run(args): Promise<ActionOutcome<SpacesCheckInOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        try {
          const snap = await ops.readBoard();
          const holdCodes = recordCodeMap(snap.holds.map((h) => h.id));
          const hold = resolveHold(args.id, snap, holdCodes);
          if (!hold) {
            return refusedOutcome("not_found", "Booking not found", "Run spaces.list to inspect booking short codes and IDs.", "id");
          }
          const sp = snap.spaces.find((s) => s.id === hold.space);
          if (!sp) {
            return refusedOutcome("not_found", "Space not found", "Run spaces.list to inspect available spaces.", "id");
          }
          if (args.qrToken !== undefined && args.qrToken.trim() !== "" && parseVenueQrToken(args.qrToken, sp.id) === null) {
            return refusedOutcome(
              "invalid",
              "Invalid check-in code. Scan the QR code at the room.",
              "Scan or pass a valid venue QR token for this space and retry spaces.checkIn.",
              "qrToken",
            );
          }
          await ops.checkInHold(hold.id, args.qrToken);
          return {
            ok: true,
            data: {
              id: hold.id,
              code: holdCodes.get(hold.id) ?? shortCodeOfId(hold.id, holdCodes),
              checkedIn: true,
            },
          };
        } catch (err) {
          const base = actionErrorOf(err);
          if (base.messageKey.includes("Invalid check-in code")) {
            return fail(err, "Scan or pass a valid venue QR token for this space and retry spaces.checkIn.", {
              code: "invalid",
              field: "qrToken",
            });
          }
          return fail(err, "Verify the booking ID and venue QR token, then retry spaces.checkIn.");
        }
      },
    },
    saveSpace: {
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
        stewardBadge: s.optional(s.doc(s.string(80), "Optional steward badge slug")),
        screenForm: s.optional(s.doc(s.string(SPACE_SCREEN_FORM_MAX), "Optional screening form ID")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        name: s.string(),
      }),
      errs: {
        forbidden: "Only coordinators or curators can manage spaces.",
        invalid: "Enter a space name.",
      },
      async run(args): Promise<ActionOutcome<SpacesSaveSpaceOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        try {
          const snap = await ops.readBoard();
          const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
          const existing = args.id !== undefined && args.id.trim() !== "" ? resolveSpace(args.id, snap, spaceCodes) : undefined;
          const allowed = existing ? canManageSpaceOnBoard(snap, existing.id) : snap.canManageCity === true;
          if (!allowed) {
            return refusedOutcome(
              "forbidden",
              "Only coordinators or curators can manage spaces.",
              "Sign in with a coordinator, curator, or space steward identity before managing spaces.",
            );
          }
          if (args.name.trim() === "") {
            return refusedOutcome("invalid", "Enter a space name.", "Pass a non-empty space name in --name.", "name");
          }
          const resolvedId = existing?.id ?? (args.id !== undefined && args.id.trim() !== "" ? args.id.trim() : undefined);
          const access: SimpleAccessSpec | undefined = args.access
            ? {
                baseGroup: args.access.baseGroup,
                needAny: args.access.needAny.filter(isAtomId),
                pauseCooldown: args.access.pauseCooldown,
                ...(args.access.cohortRef !== undefined ? { cohortRef: args.access.cohortRef } : {}),
              }
            : undefined;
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
            ...(access !== undefined ? { access } : {}),
            ...(args.stewardBadge !== undefined ? { stewardBadge: args.stewardBadge } : {}),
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
        } catch (err) {
          return fail(err, "Verify manager permissions and space details, then retry spaces.saveSpace.");
        }
      },
    },
    removeSpace: {
      doc: "Deactivate a space by short code, slug, or ID (coordinators/curators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Space short code, slug, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        removed: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators or curators can manage spaces.",
        not_found: "Space not found.",
      },
      async run({ id }): Promise<ActionOutcome<SpacesRemoveSpaceOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        try {
          const snap = await ops.readBoard();
          if (snap.canManageCity !== true) {
            return refusedOutcome(
              "forbidden",
              "Only coordinators or curators can manage spaces.",
              "Sign in with a coordinator or curator identity before removing spaces.",
            );
          }
          const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
          const existing = resolveSpace(id, snap, spaceCodes);
          if (!existing) {
            return refusedOutcome("not_found", "Space not found", "Run spaces.list to inspect space short codes and IDs.", "id");
          }
          await ops.removeSpace(existing.id);
          return {
            ok: true,
            data: {
              id: existing.id,
              code: spaceCodes.get(existing.id) ?? shortCodeOfId(existing.id, spaceCodes),
              removed: true,
            },
          };
        } catch (err) {
          return fail(err, "Run spaces.list to verify space ID and manager permissions, then retry spaces.removeSpace.");
        }
      },
    },
    uploadPhoto: {
      doc: "Store a space image into device/city file storage and return its CID descriptor.",
      effect: "write",
      args: s.object({
        bytes: s.doc(s.bytes(4_000_000), "Image file bytes"),
        type: s.doc(s.text(120), "Image MIME type"),
        caption: s.optional(s.doc(s.string(120), "Optional photo caption")),
      }),
      ret: s.object({
        cid: s.string(),
        mime: s.string(),
        size: s.int(),
        caption: s.optional(s.string()),
      }),
      errs: {
        unavailable: "Photo storage isn’t available on this device.",
      },
      async run(args): Promise<ActionOutcome<SpacesUploadPhotoOutput>> {
        if (ops.hasFiles && !ops.hasFiles()) {
          return refusedOutcome(
            "unavailable",
            "Photo storage isn’t available on this device.",
            "Enable device file storage before running spaces.uploadPhoto.",
          );
        }
        try {
          const draft = await ops.uploadPhoto({
            bytes: args.bytes,
            type: args.type,
            ...(args.caption !== undefined ? { caption: args.caption } : {}),
          });
          return {
            ok: true,
            data: {
              cid: draft.cid,
              mime: draft.mime,
              size: draft.size,
              ...(draft.caption !== undefined ? { caption: draft.caption } : {}),
            },
          };
        } catch (err) {
          return fail(err, "Ensure file storage is enabled and image is under 4 MB, then retry spaces.uploadPhoto.");
        }
      },
    },
    venueQr: {
      doc: "Generate or retrieve the venue check-in QR token for a space (managers only).",
      effect: "write",
      args: s.object({
        space: s.doc(s.text(256), "Space short code, slug, or ID"),
      }),
      ret: s.object({
        spaceId: s.string(),
        spaceCode: s.string(),
        token: s.string(),
      }),
      errs: {
        forbidden: "Only coordinators, curators, or space stewards can retrieve venue QR tokens.",
        not_found: "Space not found.",
        conflict: "Turn on check-in for this space first.",
      },
      async run({ space }): Promise<ActionOutcome<SpacesVenueQrOutput>> {
        try {
          const snap = await ops.readBoard();
          const spaceCodes = recordCodeMap(snap.spaces.map((sp) => sp.id));
          const sp = resolveSpace(space, snap, spaceCodes);
          if (!sp) {
            if (!snap.canManage) {
              return refusedOutcome(
                "forbidden",
                "Only coordinators or curators can manage spaces.",
                "Sign in with a coordinator, curator, or space steward identity before fetching venue QR tokens.",
              );
            }
            return refusedOutcome("not_found", "Space not found", "Run spaces.list to inspect space short codes and IDs.", "space");
          }
          if (!canManageSpaceOnBoard(snap, sp.id)) {
            return refusedOutcome(
              "forbidden",
              "Only coordinators or curators can manage spaces.",
              "Sign in with a coordinator, curator, or space steward identity before fetching venue QR tokens.",
            );
          }
          if (!sp.graceMin || !sp.checkinPub) {
            return refusedOutcome(
              "conflict",
              "Turn on check-in for this space first.",
              "Enable check-in grace minutes via spaces.saveSpace --graceMin, then retry spaces.venueQr.",
            );
          }
          const token = await ops.venueQrToken(sp.id);
          return {
            ok: true,
            data: {
              spaceId: sp.id,
              spaceCode: spaceCodes.get(sp.id) ?? shortCodeOfId(sp.id, spaceCodes),
              token,
            },
          };
        } catch (err) {
          return fail(err, "Enable check-in grace minutes on the space first, then retry spaces.venueQr.");
        }
      },
    },
    saveBadge: {
      doc: "Create or update a space role badge (coordinators/curators only).",
      effect: "write",
      args: s.object({
        slug: s.optional(s.doc(s.string(80), "Optional stable badge slug")),
        title: s.doc(s.string(BADGE_TITLE_MAX), "Role display title"),
        about: s.optional(s.doc(s.string(BADGE_ABOUT_MAX), "Role description")),
        issuerBadge: s.optional(s.doc(s.string(80), "Optional delegated issuer badge slug")),
      }),
      ret: s.object({
        slug: s.string(),
        title: s.string(),
      }),
      errs: {
        forbidden: "Only coordinators or curators can manage spaces.",
        invalid: "Enter a role name.",
      },
      async run(args): Promise<ActionOutcome<SpacesSaveBadgeOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        try {
          const snap = await ops.readBoard();
          if (snap.canManageCity !== true) {
            return refusedOutcome(
              "forbidden",
              "Only coordinators or curators can manage spaces.",
              "Sign in with a coordinator or curator identity before managing role badges.",
            );
          }
          if (args.title.trim() === "") {
            return refusedOutcome("invalid", "Enter a role name.", "Pass a non-empty role title in --title.", "title");
          }
          const slug = await ops.saveBadge({
            ...(args.slug !== undefined ? { slug: args.slug } : {}),
            title: args.title,
            ...(args.about !== undefined ? { about: args.about } : {}),
            ...(args.issuerBadge !== undefined ? { issuerBadge: args.issuerBadge } : {}),
          });
          return { ok: true, data: { slug, title: args.title.trim().slice(0, BADGE_TITLE_MAX) } };
        } catch (err) {
          return fail(err, "Verify coordinator/curator permissions and retry spaces.saveBadge.");
        }
      },
    },
    grantBadge: {
      doc: "Grant a space role badge to a resident by DID or short identifier.",
      effect: "write",
      args: s.object({
        badge: s.doc(s.text(80), "Badge slug"),
        subject: s.doc(s.text(256), "Resident DID or @handle"),
        note: s.optional(s.doc(s.string(BADGE_NOTE_MAX), "Optional grant note")),
        expiresAt: s.optional(s.doc(s.int(), "Optional expiration timestamp in epoch ms")),
      }),
      ret: s.object({
        badge: s.string(),
        subject: s.string(),
        active: s.boolean(),
      }),
      errs: {
        forbidden: "You don’t have permission to grant this role.",
        not_found: "Role not found.",
        invalid: "Select a resident.",
      },
      async run(args): Promise<ActionOutcome<SpacesBadgeGrantOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        try {
          const snap = await ops.readBoard();
          const badgeDef = snap.cohorts?.badges.find((b) => b.slug === args.badge);
          if (!badgeDef || !snap.cohorts) {
            return refusedOutcome("not_found", "Role not found", "Run spaces.list to inspect available role badge slugs.", "badge");
          }
          if (!canIssueBadge(badgeDef, snap.cohorts, snap.me)) {
            return refusedOutcome(
              "forbidden",
              "You don’t have permission to grant this role.",
              "Sign in as a coordinator, curator, or delegated badge issuer before granting this role.",
            );
          }
          const resolved = resolvePersonSlug(args.subject.trim(), snap.residents ?? []) ?? args.subject.trim();
          if (resolved === "") {
            return refusedOutcome("invalid", "Select a resident.", "Pass a resident DID or @handle in --subject.", "subject");
          }
          await ops.grantBadge({
            badge: args.badge,
            subject: resolved,
            ...(args.note !== undefined ? { note: args.note } : {}),
            ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt } : {}),
          });
          return { ok: true, data: { badge: args.badge, subject: resolved, active: true } };
        } catch (err) {
          return fail(err, "Run spaces.list to inspect badge slugs and retry spaces.grantBadge.");
        }
      },
    },
    revokeBadge: {
      doc: "Revoke a space role badge from a resident.",
      effect: "write",
      args: s.object({
        badge: s.doc(s.text(80), "Badge slug"),
        subject: s.doc(s.text(256), "Resident DID or @handle"),
      }),
      ret: s.object({
        badge: s.string(),
        subject: s.string(),
        active: s.boolean(),
      }),
      errs: {
        forbidden: "You don’t have permission to grant this role.",
        not_found: "Role not found.",
        invalid: "Select a resident.",
      },
      async run(args): Promise<ActionOutcome<SpacesBadgeGrantOutput>> {
        if (ops.isClosed?.()) return cityClosedError();
        try {
          const snap = await ops.readBoard();
          const badgeDef = snap.cohorts?.badges.find((b) => b.slug === args.badge);
          if (!badgeDef || !snap.cohorts) {
            return refusedOutcome("not_found", "Role not found", "Run spaces.list to inspect available role badge slugs.", "badge");
          }
          if (!canIssueBadge(badgeDef, snap.cohorts, snap.me)) {
            return refusedOutcome(
              "forbidden",
              "You don’t have permission to grant this role.",
              "Sign in as a coordinator, curator, or delegated badge issuer before revoking this role.",
            );
          }
          const resolved = resolvePersonSlug(args.subject.trim(), snap.residents ?? []) ?? args.subject.trim();
          if (resolved === "") {
            return refusedOutcome("invalid", "Select a resident.", "Pass a resident DID or @handle in --subject.", "subject");
          }
          await ops.revokeBadge(args.badge, resolved);
          return { ok: true, data: { badge: args.badge, subject: resolved, active: false } };
        } catch (err) {
          return fail(err, "Run spaces.list to inspect badge holders and retry spaces.revokeBadge.");
        }
      },
    },
  });
}

export type SpacesCommands = ReturnType<typeof spacesCommands>;
