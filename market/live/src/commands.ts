import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  defineCommands,
  type LivePackFile,
  type NextStepResolver,
  recordCodeMap,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import { type Live, type LiveEvent, type Room, SAY_MAX, type Thought } from "./model.ts";

interface LiveRefusalCatalog {
  readonly writer: string;
  readonly liker: string;
  readonly early: string;
  readonly late: string;
  readonly earlyLike: string;
  readonly lateLike: string;
  readonly host: string;
  readonly mine: string;
  readonly selfLike: string;
  readonly hiddenLike: string;
  readonly marked: string;
  readonly dup: string;
  readonly off: string;
  readonly closed: string;
  readonly empty: string;
  readonly noAi: string;
  readonly resident: string;
  readonly re: string;
  readonly elsewhere: string;
  readonly kind: string;
  readonly ring: string;
  readonly noAnon: string;
  readonly already: string;
}

interface LiveCommandOps {
  readonly refused: LiveRefusalCatalog;
  readLive(): Promise<Live>;
  exportPack(eventId: string): Promise<LivePackFile | undefined>;
  say(event: string, text: string, options?: { readonly named?: boolean; readonly re?: string }): Promise<void>;
  like(event: string, thought: string, on: boolean): Promise<void>;
  hide(event: string, thought: string): Promise<void>;
  restore(event: string, thought: string): Promise<void>;
  mark(event: string, thought: string, as: "off" | "dup", of?: string): Promise<void>;
  unmark(event: string, thought: string): Promise<void>;
  seal(event: string, input?: { readonly title?: string; readonly about?: string }): Promise<void>;
  draftAbout(event: string): Promise<string>;
  ask(event: string, poke: boolean): Promise<void>;
}

const thoughtSchema = s.object({
  id: s.string(),
  code: s.string(),
  by: s.string(),
  at: s.int(),
  text: s.string(),
  ups: s.int(),
  state: s.oneOf("open", "hide"),
  anon: s.boolean(),
  mine: s.boolean(),
  liked: s.boolean(),
  pending: s.boolean(),
  re: s.optional(s.string()),
  mark: s.optional(s.oneOf("off", "dup")),
  dupOf: s.optional(s.string()),
});

const eventSummarySchema = s.object({
  id: s.string(),
  code: s.string(),
  title: s.string(),
  start: s.int(),
  end: s.int(),
  place: s.string(),
  state: s.string(),
  live: s.boolean(),
  going: s.int(),
  here: s.int(),
  thoughts: s.int(),
  people: s.int(),
  sealed: s.boolean(),
});

const packQuoteSchema = s.object({
  id: s.string(),
  by: s.string(),
  at: s.int(),
  text: s.string(),
  ups: s.int(),
  re: s.optional(s.string()),
  mark: s.optional(s.oneOf("off", "dup")),
  dupOf: s.optional(s.string()),
  anon: s.optional(s.boolean()),
});

const packViewSchema = s.object({
  id: s.int(),
  slot: s.int(),
  name: s.string(),
  n: s.int(),
  say: s.string(),
  quoteIds: s.array(s.string()),
});

function parseCursorOffset(cursor: string | undefined, totalLen: number): number {
  const trimmed = cursor?.trim() ?? "";
  if (trimmed === "") return 0;
  const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
  return match ? Math.min(totalLen, Number.parseInt(match[1] ?? "0", 10)) : totalLen;
}

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf?: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let start = 0;
  if (trimmed !== "") {
    const matched = keyOf ? all.findIndex((item) => keyOf(item) === trimmed) : -1;
    start = matched >= 0 ? matched + 1 : parseCursorOffset(trimmed, all.length);
  }
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  const last = page.at(-1);
  const lastKey = last !== undefined && keyOf ? keyOf(last) : "";
  return { items: page, nextCursor: lastKey !== "" ? lastKey : String(start + page.length) };
}

function paginateTriple<A, B, C>(
  firstAll: readonly A[],
  secondAll: readonly B[],
  thirdAll: readonly C[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly first: readonly A[]; readonly second: readonly B[]; readonly third: readonly C[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") {
    return { first: firstAll, second: secondAll, third: thirdAll };
  }
  const maxLen = Math.max(firstAll.length, secondAll.length, thirdAll.length);
  const start = parseCursorOffset(trimmed, maxLen);
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : maxLen;
  const first = cap === 0 ? [] : firstAll.slice(start, start + cap);
  const second = cap === 0 ? [] : secondAll.slice(start, start + cap);
  const third = cap === 0 ? [] : thirdAll.slice(start, start + cap);
  const hasMore =
    cap > 0 &&
    (start + first.length < firstAll.length || start + second.length < secondAll.length || start + third.length < thirdAll.length);
  return {
    first,
    second,
    third,
    ...(hasMore ? { nextCursor: String(start + cap) } : {}),
  };
}

function eventCodeMap(snap: Live): ReadonlyMap<string, string> {
  return recordCodeMap(snap.events.keys());
}

function resolveEvent(snap: Live, rawEvent: string): LiveEvent | undefined {
  const trimmed = rawEvent.trim();
  if (trimmed === "") return undefined;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {}
  const direct = snap.events.get(decoded) ?? snap.events.get(trimmed);
  if (direct) return direct;
  const codes = eventCodeMap(snap);
  return resolveRecordSlug(
    decoded,
    snap.events.values(),
    (e) => e.id,
    (e) => e.title,
    codes,
  );
}

function allThoughtsOf(room: Room | undefined): readonly Thought[] {
  return room ? [...room.open, ...room.hidden] : [];
}

function resolveThoughtId(room: Room | undefined, rawThought: string): string {
  const trimmed = rawThought.trim();
  if (trimmed === "" || !room) return trimmed;
  const all = allThoughtsOf(room);
  const exact = all.find((x) => x.id === trimmed);
  if (exact) return exact.id;
  const codes = recordCodeMap(all.map((x) => x.id));
  const matched = resolveRecordSlug(trimmed, all, (x) => x.id, undefined, codes);
  return matched ? matched.id : trimmed;
}

function serializeThought(t: Thought, codes: ReadonlyMap<string, string>) {
  return {
    id: t.id,
    code: codes.get(t.id) ?? shortCodeOfId(t.id, codes),
    by: t.by,
    at: t.at,
    text: t.text,
    ups: t.ups,
    state: t.state,
    anon: t.anon === true,
    mine: t.mine === true,
    liked: t.liked === true,
    pending: t.pending,
    ...(t.re !== undefined ? { re: t.re } : {}),
    ...(t.mark !== undefined ? { mark: t.mark } : {}),
    ...(t.dupOf !== undefined ? { dupOf: t.dupOf } : {}),
  };
}

function eventNotFound(): ErrOutcome {
  return {
    ok: false,
    error: {
      code: "not_found",
      field: "event",
      retryable: false,
      messageKey: "Couldn’t find the event.",
      nextStep: "Run live.list --all to inspect available event IDs and short codes.",
    },
  };
}

function mapLiveError(err: unknown, refused: LiveRefusalCatalog, fallbackNextStep: string): ErrOutcome {
  if (err instanceof Error) {
    const msg = err.message;
    const known: readonly (readonly [string, ActionErrorCode, string, string | undefined])[] = [
      [refused.writer, "forbidden", "Check in to this event before posting thoughts.", undefined],
      [refused.liker, "forbidden", "Check in to this event before leaning on thoughts.", undefined],
      [refused.early, "conflict", "Wait until the event starts before posting thoughts.", undefined],
      [refused.late, "conflict", "This event has ended; export or view its sealed report instead.", undefined],
      [refused.earlyLike, "conflict", "Wait until the event starts before leaning on thoughts.", undefined],
      [refused.lateLike, "conflict", "This event has ended; leaning is closed.", undefined],
      [refused.host, "forbidden", "Sign in as an event host or moderator to run moderation or seal commands.", undefined],
      [refused.mine, "forbidden", "Ask the moderator who hid this thought to restore it.", "thought"],
      [refused.selfLike, "conflict", "Pick another participant's thought via live.show before leaning.", "thought"],
      [refused.hiddenLike, "conflict", "Restore the thought first or pick an open thought via live.show.", "thought"],
      [refused.marked, "forbidden", "Ask the moderator who marked this thought to unmark it.", "thought"],
      [refused.dup, "invalid", "Pass --of <thought-code> pointing to another thought in the same room.", "of"],
      [refused.off, "unavailable", "Enable Live on this event before posting or sealing.", "event"],
      [refused.closed, "forbidden", "This city is closed and read-only.", undefined],
      [refused.empty, "conflict", "Post at least one public thought before sealing the room.", undefined],
      [refused.noAi, "unavailable", "Enable svc.ai on the city host before drafting a summary.", undefined],
      [refused.resident, "forbidden", "Join this city as a resident before posting thoughts.", undefined],
      [refused.re, "not_found", "Run live.show to pick an open thought ID or short code for --re.", "re"],
      [refused.elsewhere, "not_found", "Run live.show to inspect thought IDs and short codes in this room.", "thought"],
      [refused.kind, "invalid", "Pass --as off or --as dup.", "as"],
      [refused.ring, "conflict", "Choose a non-cyclic target thought for --of.", "of"],
      [refused.noAnon, "unavailable", "Pass --named true to post with your resident identity.", "named"],
      [refused.already, "conflict", "Pass --named true to post from this device.", "named"],
    ];
    for (const [text, code, nextStep, field] of known) {
      if (msg === text) {
        return {
          ok: false,
          error: {
            code,
            ...(field !== undefined ? { field } : {}),
            retryable: false,
            messageKey: text,
            nextStep,
          },
        };
      }
    }
  }
  const base = actionErrorOf(err);
  return { ok: false, error: { ...base, nextStep: base.nextStep ?? fallbackNextStep } };
}

type ErrOutcome = Readonly<{ readonly ok: false; readonly error: ActionError }>;

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown>;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: CommandConfirm<NoInfer<A>>;
  readonly nextStep?: NextStepResolver;
  readonly run: (args: NoInfer<A>, env?: CommandEnv) => Promise<ActionOutcome<R>>;
}) {
  return spec;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> }
    ? [A] extends [never]
      ? Record<never, never>
      : A
    : Record<never, never>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export function liveCommands(ops: LiveCommandOps) {
  const guard = async <T>(nextStep: string, fn: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return mapLiveError(err, ops.refused, nextStep);
    }
  };

  const withThought = <T>(
    rawEvent: string,
    rawThought: string,
    nextStep: string,
    fn: (ctx: {
      readonly snap: Live;
      readonly event: LiveEvent;
      readonly room: Room | undefined;
      readonly thoughtId: string;
      readonly base: { readonly eventId: string; readonly eventCode: string; readonly thoughtId: string; readonly thoughtCode: string };
    }) => Promise<T>,
  ): Promise<ActionOutcome<T>> =>
    guard(nextStep, async () => {
      const snap = await ops.readLive();
      const event = resolveEvent(snap, rawEvent);
      if (!event) return eventNotFound();
      const room = snap.rooms.get(event.id);
      const thoughtId = resolveThoughtId(room, rawThought);
      const evCodes = eventCodeMap(snap);
      const tCodes = recordCodeMap(allThoughtsOf(room).map((x) => x.id));
      const base = {
        eventId: event.id,
        eventCode: evCodes.get(event.id) ?? shortCodeOfId(event.id, evCodes),
        thoughtId,
        thoughtCode: tCodes.get(thoughtId) ?? shortCodeOfId(thoughtId, tCodes),
      };
      return { ok: true, data: await fn({ snap, event, room, thoughtId, base }) };
    });

  const defs = {
    list: cmd({
      doc: "List live discussion rooms and their participation counts from local state.",
      effect: "read",
      args: s.object({
        all: s.optional(s.doc(s.boolean(), "Include events without Live enabled (default false)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        city: s.object({ id: s.string(), name: s.string(), resident: s.boolean(), manage: s.boolean() }),
        ai: s.boolean(),
        anon: s.boolean(),
        events: s.array(eventSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry live.list.",
      async run(args) {
        const snap = await ops.readLive();
        const codes = eventCodeMap(snap);
        let list = [...snap.events.values()];
        if (args.all !== true) list = list.filter((e) => e.live === true);
        list.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
        const page = paginateItems(list, args.limit, args.cursor, (e) => e.id);
        return {
          ok: true,
          data: {
            city: snap.city,
            ai: snap.ai,
            anon: snap.anon === true,
            events: page.items.map((e) => {
              const room = snap.rooms.get(e.id);
              return {
                id: e.id,
                code: codes.get(e.id) ?? shortCodeOfId(e.id, codes),
                title: e.title,
                start: e.start,
                end: e.end,
                place: e.place,
                state: e.state,
                live: e.live === true,
                going: e.going,
                here: e.here,
                thoughts: room?.open.length ?? 0,
                people: room?.placed.people ?? 0,
                sealed: room?.report !== null && room?.report !== undefined,
              };
            }),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    show: cmd({
      doc: "Inspect a live room's thoughts, viewpoint clusters, consensus, and seal status.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        includeHidden: s.optional(s.doc(s.boolean(), "Include moderator-hidden thoughts (default false)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of thoughts and viewpoint clusters to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        event: s.object({
          id: s.string(),
          code: s.string(),
          title: s.string(),
          start: s.int(),
          end: s.int(),
          place: s.string(),
          state: s.string(),
          live: s.boolean(),
          canWrite: s.boolean(),
          here: s.int(),
        }),
        people: s.int(),
        voices: s.int(),
        heard: s.oneOf("off", "idle", "busy"),
        pending: s.int(),
        agree: s.optional(thoughtSchema),
        report: s.optional(
          s.object({
            by: s.string(),
            key: s.string(),
            title: s.string(),
            about: s.string(),
            archivedAt: s.int(),
            pending: s.boolean(),
          }),
        ),
        views: s.array(
          s.object({
            id: s.int(),
            slot: s.int(),
            name: s.string(),
            say: s.string(),
            n: s.int(),
            thoughtIds: s.array(s.string()),
          }),
        ),
        thoughts: s.array(thoughtSchema),
        hidden: s.array(thoughtSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "Couldn't find the event.",
      },
      nextStep: "Run live.list to inspect available events and retry live.show.",
      async run(args) {
        const snap = await ops.readLive();
        const e = resolveEvent(snap, args.event);
        if (!e) return eventNotFound();
        const room = snap.rooms.get(e.id);
        const evCodes = eventCodeMap(snap);
        const tCodes = recordCodeMap(allThoughtsOf(room).map((x) => x.id));
        const allViews = (room?.views ?? []).map((v) => ({
          id: v.id,
          slot: v.slot,
          name: v.name,
          say: v.say,
          n: v.n,
          thoughtIds: v.says.map((x) => x.id),
        }));
        const allThoughts = (room?.flow ?? []).map((x) => serializeThought(x, tCodes));
        const allHidden = args.includeHidden === true ? (room?.hidden ?? []).map((x) => serializeThought(x, tCodes)) : [];
        const paged = paginateTriple(allViews, allThoughts, allHidden, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            event: {
              id: e.id,
              code: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              title: e.title,
              start: e.start,
              end: e.end,
              place: e.place,
              state: e.state,
              live: e.live === true,
              canWrite: e.canWrite,
              here: e.here,
            },
            people: room?.placed.people ?? 0,
            voices: room?.voices ?? 0,
            heard: room?.heard ?? "off",
            pending: room?.pending ?? 0,
            ...(room?.agree ? { agree: serializeThought(room.agree, tCodes) } : {}),
            ...(room?.report ? { report: room.report } : {}),
            views: paged.first,
            thoughts: paged.second,
            hidden: paged.third,
            ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
          },
        };
      },
    }),
    ask: cmd({
      doc: "Post a question or thought to a live event room (optionally named or replying to an existing thought).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        text: s.doc(s.text(SAY_MAX), "Thought or question text (up to 280 characters)"),
        named: s.optional(s.doc(s.boolean(), "When true, post with resident identity instead of anonymous pass")),
        re: s.optional(s.doc(s.string(256), "Optional parent thought ID or short code to reply to")),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        text: s.string(),
        named: s.optional(s.boolean()),
        re: s.optional(s.string()),
      }),
      errs: {
        invalid: "Thought text is empty or exceeds 280 characters.",
        forbidden: "Check in or sign in before posting thoughts.",
        not_found: "Event or reply target thought was not found.",
      },
      async run(args) {
        const trimmed = args.text.trim();
        if (trimmed === "" || [...trimmed].length > SAY_MAX) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Thought text must be between 1 and 280 characters.",
              nextStep: `Pass non-empty --text up to ${SAY_MAX} characters.`,
            },
          };
        }
        return guard("Verify event check-in status and retry live.ask.", async () => {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const room = snap.rooms.get(e.id);
          const resolvedRe = args.re !== undefined && args.re.trim() !== "" ? resolveThoughtId(room, args.re) : undefined;
          await ops.say(e.id, trimmed, {
            ...(args.named !== undefined ? { named: args.named } : {}),
            ...(resolvedRe !== undefined ? { re: resolvedRe } : {}),
          });
          const codes = eventCodeMap(snap);
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: codes.get(e.id) ?? shortCodeOfId(e.id, codes),
              text: trimmed,
              ...(args.named !== undefined ? { named: args.named } : {}),
              ...(resolvedRe !== undefined ? { re: resolvedRe } : {}),
            },
          };
        });
      },
    }),
    lean: cmd({
      doc: "Upvote (lean toward) or remove a lean on a thought in a live room.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        thought: s.doc(s.text(256), "Thought ID or short code"),
        on: s.optional(s.doc(s.boolean(), "True to lean/upvote (default true), false to remove")),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        thoughtId: s.string(),
        thoughtCode: s.string(),
        on: s.boolean(),
      }),
      errs: {
        forbidden: "Check in before leaning on thoughts.",
        conflict: "Cannot lean on your own or a hidden thought.",
        not_found: "Event or thought was not found.",
      },
      run: (args) =>
        withThought(
          args.event,
          args.thought,
          "Inspect open thoughts via live.show and retry live.lean.",
          async ({ event, thoughtId, base }) => {
            const on = args.on ?? true;
            await ops.like(event.id, thoughtId, on);
            return { ...base, on };
          },
        ),
    }),
    hide: cmd({
      doc: "Hide a thought from the live room (hosts and moderators only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        thought: s.doc(s.text(256), "Thought ID or short code"),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        thoughtId: s.string(),
        thoughtCode: s.string(),
        hidden: s.boolean(),
      }),
      errs: {
        forbidden: "Only hosts can hide thoughts.",
        not_found: "Event or thought was not found.",
      },
      run: (args) =>
        withThought(
          args.event,
          args.thought,
          "Verify host permissions and thought code via live.show, then retry.",
          async ({ event, thoughtId, base }) => {
            await ops.hide(event.id, thoughtId);
            return { ...base, hidden: true };
          },
        ),
    }),
    restore: cmd({
      doc: "Restore a previously hidden thought in the live room (hosts and moderators only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        thought: s.doc(s.text(256), "Thought ID or short code"),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        thoughtId: s.string(),
        thoughtCode: s.string(),
        restored: s.boolean(),
      }),
      errs: {
        forbidden: "Only the host who hid this thought can restore it.",
        not_found: "Event or thought was not found.",
      },
      run: (args) =>
        withThought(
          args.event,
          args.thought,
          "Verify moderator permissions and hidden thoughts via live.show --includeHidden true.",
          async ({ event, thoughtId, base }) => {
            await ops.restore(event.id, thoughtId);
            return { ...base, restored: true };
          },
        ),
    }),
    mark: cmd({
      doc: "Mark a thought as off-topic (off) or duplicate (dup) of another thought (hosts and moderators only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        thought: s.doc(s.text(256), "Thought ID or short code"),
        as: s.doc(s.oneOf("off", "dup"), "Moderation mark: off or dup"),
        of: s.optional(s.doc(s.string(256), "Target canonical thought ID or short code when marking dup")),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        thoughtId: s.string(),
        thoughtCode: s.string(),
        as: s.oneOf("off", "dup"),
        of: s.optional(s.string()),
      }),
      errs: {
        invalid: "Duplicate mark requires a valid --of thought in the same room.",
        forbidden: "Only hosts can mark thoughts.",
        conflict: "Cannot create a duplicate cycle.",
      },
      run: (args) =>
        withThought(
          args.event,
          args.thought,
          "Verify host permissions and thought codes via live.show, then retry live.mark.",
          async ({ event, room, thoughtId, base }) => {
            const ofId = args.of !== undefined && args.of.trim() !== "" ? resolveThoughtId(room, args.of) : undefined;
            await ops.mark(event.id, thoughtId, args.as, ofId);
            return { ...base, as: args.as, ...(ofId !== undefined ? { of: ofId } : {}) };
          },
        ),
    }),
    unmark: cmd({
      doc: "Remove an off-topic or duplicate moderation mark from a thought (hosts and moderators only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        thought: s.doc(s.text(256), "Thought ID or short code"),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        thoughtId: s.string(),
        thoughtCode: s.string(),
        unmarked: s.boolean(),
      }),
      errs: {
        forbidden: "Only the host who marked this thought can unmark it.",
        not_found: "Event or thought was not found.",
      },
      run: (args) =>
        withThought(args.event, args.thought, "Verify host permissions and retry live.unmark.", async ({ event, thoughtId, base }) => {
          await ops.unmark(event.id, thoughtId);
          return { ...base, unmarked: true };
        }),
    }),
    seal: cmd({
      doc: "Seal a live event's public thoughts and viewpoint map into an Archive report (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        title: s.optional(s.doc(s.string(120), "Archive report title")),
        about: s.optional(s.doc(s.string(1000), "Optional summary sentence for the report")),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        sealed: s.boolean(),
        title: s.string(),
        about: s.string(),
        archivedAt: s.int(),
      }),
      errs: {
        forbidden: "Only hosts can seal a room into the archive.",
        conflict: "No public thoughts to save.",
        unavailable: "Live isn't turned on for this event.",
      },
      run: (args) =>
        guard("Verify host permissions and open thoughts via live.show before sealing.", async () => {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          await ops.seal(e.id, {
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.about !== undefined ? { about: args.about } : {}),
          });
          const next = await ops.readLive();
          const evCodes = eventCodeMap(next);
          const report = next.rooms.get(e.id)?.report;
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              sealed: true,
              title: report?.title ?? args.title ?? "",
              about: report?.about ?? args.about ?? "",
              archivedAt: report?.archivedAt ?? 0,
            },
          };
        }),
    }),
    draftAbout: cmd({
      doc: "Draft a concise summary sentence for a live room report using city AI (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        about: s.string(),
      }),
      errs: {
        forbidden: "Only hosts can draft a room summary.",
        unavailable: "View summarization AI isn't enabled on this host.",
        not_found: "Couldn't find the event.",
      },
      run: (args) =>
        guard("Verify host permissions and svc.ai availability, or pass --about manually to live.seal.", async () => {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const about = await ops.draftAbout(e.id);
          const evCodes = eventCodeMap(snap);
          return {
            ok: true,
            data: { eventId: e.id, eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes), about },
          };
        }),
    }),
    summarize: cmd({
      doc: "Trigger AI viewpoint clustering for a live room (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        poke: s.optional(s.doc(s.boolean(), "Request immediate clustering pass when eligible (default true)")),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        heard: s.oneOf("off", "idle", "busy"),
        views: s.int(),
      }),
      errs: {
        not_found: "Couldn't find the event.",
      },
      run: (args) =>
        guard("Verify svc.ai availability and retry live.summarize.", async () => {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          await ops.ask(e.id, args.poke ?? true);
          const next = await ops.readLive();
          const evCodes = eventCodeMap(next);
          const room = next.rooms.get(e.id);
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              heard: room?.heard ?? "off",
              views: room?.views.length ?? 0,
            },
          };
        }),
    }),
    export: cmd({
      doc: "Export a live room's structured report pack JSON directly from local state.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        pack: s.object({
          v: s.int(),
          event: s.object({
            id: s.string(),
            title: s.string(),
            start: s.int(),
            end: s.int(),
            tz: s.optional(s.string()),
            place: s.optional(s.string()),
          }),
          archivedAt: s.int(),
          people: s.int(),
          says: s.int(),
          undecided: s.int(),
          agreeId: s.optional(s.string()),
          views: s.array(packViewSchema),
          looseIds: s.array(s.string()),
          quotes: s.array(packQuoteSchema),
        }),
      }),
      errs: {
        not_found: "Couldn't find the event.",
      },
      nextStep: "Run live.list to inspect available events and retry live.export.",
      async run(args) {
        const snap = await ops.readLive();
        const e = resolveEvent(snap, args.event);
        if (!e) return eventNotFound();
        const pack = await ops.exportPack(e.id);
        if (!pack) return eventNotFound();
        const evCodes = eventCodeMap(snap);
        return {
          ok: true,
          data: { eventId: e.id, eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes), pack },
        };
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type LiveCommands = ReturnType<typeof liveCommands>;
