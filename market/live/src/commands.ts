import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  type LivePackFile,
  recordCodeMap,
  resolveRecordSlug,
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

interface LiveEventSummaryItem {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly place: string;
  readonly state: LiveEvent["state"];
  readonly live: boolean;
  readonly going: number;
  readonly here: number;
  readonly thoughts: number;
  readonly people: number;
  readonly sealed: boolean;
}

interface LiveListOutput {
  readonly city: { readonly id: string; readonly name: string; readonly resident: boolean; readonly manage: boolean };
  readonly ai: boolean;
  readonly anon: boolean;
  readonly events: readonly LiveEventSummaryItem[];
}

interface LiveThoughtItem {
  readonly id: string;
  readonly code: string;
  readonly by: string;
  readonly at: number;
  readonly text: string;
  readonly ups: number;
  readonly state: "open" | "hide";
  readonly anon: boolean;
  readonly mine: boolean;
  readonly liked: boolean;
  readonly pending: boolean;
  readonly re?: string;
  readonly mark?: "off" | "dup";
  readonly dupOf?: string;
}

interface LiveShowOutput {
  readonly event: {
    readonly id: string;
    readonly code: string;
    readonly title: string;
    readonly start: number;
    readonly end: number;
    readonly place: string;
    readonly state: LiveEvent["state"];
    readonly live: boolean;
    readonly canWrite: boolean;
    readonly here: number;
  };
  readonly people: number;
  readonly voices: number;
  readonly heard: Room["heard"];
  readonly pending: number;
  readonly agree?: LiveThoughtItem;
  readonly report?: {
    readonly by: string;
    readonly key: string;
    readonly title: string;
    readonly about: string;
    readonly archivedAt: number;
    readonly pending: boolean;
  };
  readonly views: readonly {
    readonly id: number;
    readonly slot: number;
    readonly name: string;
    readonly say: string;
    readonly n: number;
    readonly thoughtIds: readonly string[];
  }[];
  readonly thoughts: readonly LiveThoughtItem[];
  readonly hidden: readonly LiveThoughtItem[];
}

interface LiveExportOutput {
  readonly eventId: string;
  readonly eventCode: string;
  readonly pack: LivePackFile;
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

interface LiveCommandArgs {
  readonly list: {
    readonly all?: boolean;
    readonly limit?: number;
  };
  readonly show: {
    readonly event: string;
    readonly includeHidden?: boolean;
  };
  readonly ask: {
    readonly event: string;
    readonly text: string;
    readonly named?: boolean;
    readonly re?: string;
  };
  readonly lean: {
    readonly event: string;
    readonly thought: string;
    readonly on?: boolean;
  };
  readonly hide: {
    readonly event: string;
    readonly thought: string;
  };
  readonly restore: {
    readonly event: string;
    readonly thought: string;
  };
  readonly mark: {
    readonly event: string;
    readonly thought: string;
    readonly as: "off" | "dup";
    readonly of?: string;
  };
  readonly unmark: {
    readonly event: string;
    readonly thought: string;
  };
  readonly seal: {
    readonly event: string;
    readonly title?: string;
    readonly about?: string;
  };
  readonly draftAbout: {
    readonly event: string;
  };
  readonly summarize: {
    readonly event: string;
    readonly poke?: boolean;
  };
  readonly export: {
    readonly event: string;
  };
}

interface LiveCommandRet {
  readonly list: LiveListOutput;
  readonly show: LiveShowOutput;
  readonly ask: {
    readonly eventId: string;
    readonly eventCode: string;
    readonly text: string;
    readonly named?: boolean;
    readonly re?: string;
  };
  readonly lean: {
    readonly eventId: string;
    readonly eventCode: string;
    readonly thoughtId: string;
    readonly thoughtCode: string;
    readonly on: boolean;
  };
  readonly hide: {
    readonly eventId: string;
    readonly eventCode: string;
    readonly thoughtId: string;
    readonly thoughtCode: string;
    readonly hidden: boolean;
  };
  readonly restore: {
    readonly eventId: string;
    readonly eventCode: string;
    readonly thoughtId: string;
    readonly thoughtCode: string;
    readonly restored: boolean;
  };
  readonly mark: {
    readonly eventId: string;
    readonly eventCode: string;
    readonly thoughtId: string;
    readonly thoughtCode: string;
    readonly as: "off" | "dup";
    readonly of?: string;
  };
  readonly unmark: {
    readonly eventId: string;
    readonly eventCode: string;
    readonly thoughtId: string;
    readonly thoughtCode: string;
    readonly unmarked: boolean;
  };
  readonly seal: {
    readonly eventId: string;
    readonly eventCode: string;
    readonly sealed: boolean;
    readonly title: string;
    readonly about: string;
    readonly archivedAt: number;
  };
  readonly draftAbout: { readonly eventId: string; readonly eventCode: string; readonly about: string };
  readonly summarize: { readonly eventId: string; readonly eventCode: string; readonly heard: Room["heard"]; readonly views: number };
  readonly export: LiveExportOutput;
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
  if (!room) return [];
  return [...room.open, ...room.hidden];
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

function serializeThought(t: Thought, codes: ReadonlyMap<string, string>): LiveThoughtItem {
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

function eventNotFound(): ActionOutcome<never> {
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

function mapLiveError(err: unknown, refused: LiveRefusalCatalog, fallbackNextStep: string): ActionOutcome<never> {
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
  return {
    ok: false,
    error: {
      ...base,
      nextStep: base.nextStep ?? fallbackNextStep,
    },
  };
}

export function liveCommands(ops: LiveCommandOps) {
  return defineCommands<LiveCommandArgs, LiveCommandRet>({
    list: {
      doc: "List live discussion rooms and their participation counts from local state.",
      effect: "read",
      args: s.object({
        all: s.optional(s.doc(s.boolean(), "Include events without Live enabled (default false)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
      }),
      ret: s.object({
        city: s.object({ id: s.string(), name: s.string(), resident: s.boolean(), manage: s.boolean() }),
        ai: s.boolean(),
        anon: s.boolean(),
        events: s.array(eventSummarySchema),
      }),
      async run(args): Promise<ActionOutcome<LiveListOutput>> {
        try {
          const snap = await ops.readLive();
          const codes = eventCodeMap(snap);
          let list = [...snap.events.values()];
          if (args.all !== true) {
            list = list.filter((e) => e.live === true);
          }
          list.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              city: snap.city,
              ai: snap.ai,
              anon: snap.anon === true,
              events: list.map((e) => {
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
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Check local device storage and retry live.list.");
        }
      },
    },
    show: {
      doc: "Inspect a live room's thoughts, viewpoint clusters, consensus, and seal status.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        includeHidden: s.optional(s.doc(s.boolean(), "Include moderator-hidden thoughts (default false)")),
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
      }),
      errs: {
        not_found: "Couldn't find the event.",
      },
      async run(args): Promise<ActionOutcome<LiveShowOutput>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const room = snap.rooms.get(e.id);
          const evCodes = eventCodeMap(snap);
          const all = allThoughtsOf(room);
          const tCodes = recordCodeMap(all.map((x) => x.id));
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
              views: (room?.views ?? []).map((v) => ({
                id: v.id,
                slot: v.slot,
                name: v.name,
                say: v.say,
                n: v.n,
                thoughtIds: v.says.map((x) => x.id),
              })),
              thoughts: (room?.flow ?? []).map((x) => serializeThought(x, tCodes)),
              hidden: args.includeHidden === true ? (room?.hidden ?? []).map((x) => serializeThought(x, tCodes)) : [],
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Run live.list to inspect available events and retry live.show.");
        }
      },
    },
    ask: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["ask"]>> {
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
        try {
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
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify event check-in status and retry live.ask.");
        }
      },
    },
    lean: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["lean"]>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const room = snap.rooms.get(e.id);
          const thoughtId = resolveThoughtId(room, args.thought);
          const on = args.on ?? true;
          await ops.like(e.id, thoughtId, on);
          const evCodes = eventCodeMap(snap);
          const tCodes = recordCodeMap(allThoughtsOf(room).map((x) => x.id));
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              thoughtId,
              thoughtCode: tCodes.get(thoughtId) ?? shortCodeOfId(thoughtId, tCodes),
              on,
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Inspect open thoughts via live.show and retry live.lean.");
        }
      },
    },
    hide: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["hide"]>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const room = snap.rooms.get(e.id);
          const thoughtId = resolveThoughtId(room, args.thought);
          await ops.hide(e.id, thoughtId);
          const evCodes = eventCodeMap(snap);
          const tCodes = recordCodeMap(allThoughtsOf(room).map((x) => x.id));
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              thoughtId,
              thoughtCode: tCodes.get(thoughtId) ?? shortCodeOfId(thoughtId, tCodes),
              hidden: true,
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify host permissions and thought code via live.show, then retry.");
        }
      },
    },
    restore: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["restore"]>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const room = snap.rooms.get(e.id);
          const thoughtId = resolveThoughtId(room, args.thought);
          await ops.restore(e.id, thoughtId);
          const evCodes = eventCodeMap(snap);
          const tCodes = recordCodeMap(allThoughtsOf(room).map((x) => x.id));
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              thoughtId,
              thoughtCode: tCodes.get(thoughtId) ?? shortCodeOfId(thoughtId, tCodes),
              restored: true,
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify moderator permissions and hidden thoughts via live.show --includeHidden true.");
        }
      },
    },
    mark: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["mark"]>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const room = snap.rooms.get(e.id);
          const thoughtId = resolveThoughtId(room, args.thought);
          const ofId = args.of !== undefined && args.of.trim() !== "" ? resolveThoughtId(room, args.of) : undefined;
          await ops.mark(e.id, thoughtId, args.as, ofId);
          const evCodes = eventCodeMap(snap);
          const tCodes = recordCodeMap(allThoughtsOf(room).map((x) => x.id));
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              thoughtId,
              thoughtCode: tCodes.get(thoughtId) ?? shortCodeOfId(thoughtId, tCodes),
              as: args.as,
              ...(ofId !== undefined ? { of: ofId } : {}),
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify host permissions and thought codes via live.show, then retry live.mark.");
        }
      },
    },
    unmark: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["unmark"]>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const room = snap.rooms.get(e.id);
          const thoughtId = resolveThoughtId(room, args.thought);
          await ops.unmark(e.id, thoughtId);
          const evCodes = eventCodeMap(snap);
          const tCodes = recordCodeMap(allThoughtsOf(room).map((x) => x.id));
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              thoughtId,
              thoughtCode: tCodes.get(thoughtId) ?? shortCodeOfId(thoughtId, tCodes),
              unmarked: true,
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify host permissions and retry live.unmark.");
        }
      },
    },
    seal: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["seal"]>> {
        try {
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
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify host permissions and open thoughts via live.show before sealing.");
        }
      },
    },
    draftAbout: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["draftAbout"]>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const about = await ops.draftAbout(e.id);
          const evCodes = eventCodeMap(snap);
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              about,
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify host permissions and svc.ai availability, or pass --about manually to live.seal.");
        }
      },
    },
    summarize: {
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
      async run(args): Promise<ActionOutcome<LiveCommandRet["summarize"]>> {
        try {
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
        } catch (err) {
          return mapLiveError(err, ops.refused, "Verify svc.ai availability and retry live.summarize.");
        }
      },
    },
    export: {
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
      async run(args): Promise<ActionOutcome<LiveExportOutput>> {
        try {
          const snap = await ops.readLive();
          const e = resolveEvent(snap, args.event);
          if (!e) return eventNotFound();
          const pack = await ops.exportPack(e.id);
          if (!pack) return eventNotFound();
          const evCodes = eventCodeMap(snap);
          return {
            ok: true,
            data: {
              eventId: e.id,
              eventCode: evCodes.get(e.id) ?? shortCodeOfId(e.id, evCodes),
              pack,
            },
          };
        } catch (err) {
          return mapLiveError(err, ops.refused, "Run live.list to inspect available events and retry live.export.");
        }
      },
    },
  });
}

export type LiveCommands = ReturnType<typeof liveCommands>;
