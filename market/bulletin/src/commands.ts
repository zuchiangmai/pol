import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  recordCodeMap,
  resolveRecordSlug,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import type { Board, BoardCity, BoardNotice } from "./model.ts";
import { NOTICE_MAX } from "./model.ts";

export interface BulletinNoticeItem {
  readonly id: string;
  readonly code: string;
  readonly by: string;
  readonly at: number;
  readonly text: string;
  readonly pending: boolean;
  readonly archived?: boolean;
}

export interface BulletinEventItem {
  readonly id: string;
  readonly start: number;
  readonly title: string;
  readonly tz?: string;
}

export interface BulletinListOutput {
  readonly city?: BoardCity;
  readonly canPost: boolean;
  readonly residents: number;
  readonly notices: readonly BulletinNoticeItem[];
}

export interface BulletinTodayOutput {
  readonly city?: BoardCity;
  readonly from: number;
  readonly to: number;
  readonly residents: number;
  readonly joined: number;
  readonly posted: number;
  readonly notices: readonly BulletinNoticeItem[];
  readonly events: readonly BulletinEventItem[];
}

export interface PostNoticeInput {
  readonly text: string;
  readonly title?: string;
  readonly pinned?: boolean;
}

export interface PostNoticeOutput {
  readonly id: string;
  readonly code: string;
  readonly key: string;
  readonly text: string;
  readonly at: number;
}

export interface TakeDownNoticeOutput {
  readonly removed: boolean;
  readonly id: string;
  readonly code: string;
}

export interface BulletinCommandOps {
  readBoard(): Promise<Board>;
  canPost(): boolean;
  cityDid(): string;
  postNotice(input: PostNoticeInput): Promise<{ readonly id: string; readonly key: string; readonly text: string; readonly at: number }>;
  removeNotice(key: string): Promise<void>;
}

const citySchema = s.object({
  id: s.doc(s.string(), "City DID"),
  name: s.doc(s.string(), "City display name"),
});

const noticeSchema = s.object({
  id: s.doc(s.string(), "Composite notice record ID (did~key)"),
  code: s.doc(s.string(), "Deterministic short code for CLI and URL addressing"),
  by: s.doc(s.string(), "Author DID"),
  at: s.doc(s.int(), "Timestamp in milliseconds when posted"),
  text: s.doc(s.string(), "Notice text"),
  pending: s.doc(s.boolean(), "True while waiting to sync to the city host"),
  archived: s.optional(s.doc(s.boolean(), "True when imported from archived V0.2 notices")),
});

const eventSchema = s.object({
  id: s.doc(s.string(), "Composite event record ID"),
  start: s.doc(s.int(), "Event start timestamp in milliseconds"),
  title: s.doc(s.string(), "Event title"),
  tz: s.optional(s.doc(s.string(), "Event timezone identifier")),
});

interface BulletinCommandArgs {
  readonly list: {
    readonly limit?: number;
    readonly by?: string;
    readonly search?: string;
    readonly includeArchived?: boolean;
  };
  readonly today: Readonly<Record<string, never>>;
  readonly post: {
    readonly text: string;
    readonly title?: string;
    readonly pinned?: boolean;
  };
  readonly takeDown: {
    readonly id: string;
  };
}

interface BulletinCommandRet {
  readonly list: BulletinListOutput;
  readonly today: BulletinTodayOutput;
  readonly post: PostNoticeOutput;
  readonly takeDown: TakeDownNoticeOutput;
}

function serializeNotice(notice: BoardNotice, codes: ReadonlyMap<string, string>): BulletinNoticeItem {
  const code = codes.get(notice.id) ?? shortCodeOfId(notice.id, codes);
  return {
    id: notice.id,
    code,
    by: notice.by,
    at: notice.at,
    text: notice.body.text,
    pending: notice.pending,
    ...(notice.archived === true ? { archived: true } : {}),
  };
}

function keyOfNotice(notice: BoardNotice): string {
  const prefix = `${notice.by}~`;
  return notice.id.startsWith(prefix) ? notice.id.slice(prefix.length) : notice.id;
}

function resolveNotice(target: string, active: readonly BoardNotice[], codes: ReadonlyMap<string, string>): BoardNotice | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const bySlug = resolveRecordSlug(trimmed, active, (n) => n.id, undefined, codes);
  if (bySlug) return bySlug;
  return active.find((n) => keyOfNotice(n) === trimmed);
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

function forbiddenCoordinator(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey: "Only coordinators can post notices.",
      nextStep: "Sign in with a city coordinator identity before posting or withdrawing notices.",
    },
  };
}

export function bulletinCommands(ops: BulletinCommandOps) {
  return defineCommands<BulletinCommandArgs, BulletinCommandRet>({
    list: {
      doc: "List notices currently posted on the city bulletin board.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of notices to return")),
        by: s.optional(s.doc(s.string(128), "Filter notices by author DID")),
        search: s.optional(s.doc(s.string(256), "Filter notices containing this text")),
        includeArchived: s.optional(s.doc(s.boolean(), "Include archived notices (default true)")),
      }),
      ret: s.object({
        city: s.optional(citySchema),
        canPost: s.boolean(),
        residents: s.int(),
        notices: s.array(noticeSchema),
      }),
      async run(args): Promise<ActionOutcome<BulletinListOutput>> {
        try {
          const snap = await ops.readBoard();
          const codes = recordCodeMap(snap.notices.map((n) => n.id));
          let list = snap.notices;
          if (args.includeArchived === false) {
            list = list.filter((n) => n.archived !== true);
          }
          if (args.by !== undefined && args.by.trim() !== "") {
            const author = args.by.trim();
            list = list.filter((n) => n.by === author);
          }
          if (args.search !== undefined && args.search.trim() !== "") {
            const needle = args.search.trim().toLowerCase();
            list = list.filter((n) => n.body.text.toLowerCase().includes(needle));
          }
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              ...(snap.city ? { city: snap.city } : {}),
              canPost: snap.can,
              residents: snap.residents,
              notices: list.map((n) => serializeNotice(n, codes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry bulletin.list.");
        }
      },
    },
    today: {
      doc: "Return today's notices, events, and newly admitted resident count from local city state.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        city: s.optional(citySchema),
        from: s.int(),
        to: s.int(),
        residents: s.int(),
        joined: s.int(),
        posted: s.int(),
        notices: s.array(noticeSchema),
        events: s.array(eventSchema),
      }),
      async run(): Promise<ActionOutcome<BulletinTodayOutput>> {
        try {
          const snap = await ops.readBoard();
          const codes = recordCodeMap(snap.notices.map((n) => n.id));
          const todays = snap.notices.filter((n) => n.at >= snap.today.from && n.at < snap.today.to).map((n) => serializeNotice(n, codes));
          return {
            ok: true,
            data: {
              ...(snap.city ? { city: snap.city } : {}),
              from: snap.today.from,
              to: snap.today.to,
              residents: snap.residents,
              joined: snap.today.joined,
              posted: snap.today.posted,
              notices: todays,
              events: snap.today.events.map((e) => ({
                id: e.id,
                start: e.start,
                title: e.title,
                ...(e.tz !== undefined ? { tz: e.tz } : {}),
              })),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry bulletin.today.");
        }
      },
    },
    post: {
      doc: "Post a new notice to the city bulletin board (coordinators only).",
      effect: "write",
      args: s.object({
        text: s.doc(s.string(NOTICE_MAX), "Notice body text"),
        title: s.optional(s.doc(s.text(80), "Optional notice title")),
        pinned: s.optional(s.doc(s.boolean(), "Pin notice on the board")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        key: s.string(),
        text: s.string(),
        at: s.int(),
      }),
      errs: {
        invalid: "Notice text is empty or exceeds the maximum length.",
        forbidden: "Only coordinators can post notices.",
      },
      async run(args): Promise<ActionOutcome<PostNoticeOutput>> {
        const trimmed = args.text.trim();
        if (trimmed === "" || [...trimmed].length > NOTICE_MAX) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Notice text is required and must be at most 1000 characters.",
              nextStep: `Pass non-empty --text up to ${NOTICE_MAX} characters.`,
            },
          };
        }
        if (!ops.canPost()) {
          return forbiddenCoordinator();
        }
        if (ops.cityDid() === "") {
          return {
            ok: false,
            error: {
              code: "not_found",
              retryable: false,
              messageKey: "No city is selected on this device.",
              nextStep: "Pass --city <did-or-url> or join a city before posting a notice.",
            },
          };
        }
        try {
          const title = args.title?.trim();
          const posted = await ops.postNotice({
            text: trimmed,
            ...(title && title !== "" ? { title } : {}),
            ...(args.pinned === true ? { pinned: true } : {}),
          });
          const snap = await ops.readBoard();
          const codes = recordCodeMap(snap.notices.map((n) => n.id));
          const code = codes.get(posted.id) ?? shortCodeOfId(posted.id, codes);
          return {
            ok: true,
            data: {
              id: posted.id,
              code,
              key: posted.key,
              text: posted.text,
              at: posted.at,
            },
          };
        } catch (err) {
          return fail(err, "Verify coordinator permissions and device storage, then retry bulletin.post.");
        }
      },
    },
    takeDown: {
      doc: "Withdraw an active notice by short code or full record ID (coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Notice short code, record key, or full did~key ID"),
      }),
      ret: s.object({
        removed: s.boolean(),
        id: s.string(),
        code: s.string(),
      }),
      errs: {
        forbidden: "Only coordinators can post notices.",
        not_found: "No active notice matches the given code or ID.",
      },
      async run({ id }): Promise<ActionOutcome<TakeDownNoticeOutput>> {
        if (!ops.canPost()) {
          return forbiddenCoordinator();
        }
        try {
          const snap = await ops.readBoard();
          const active = snap.notices.filter((n) => n.archived !== true);
          const codes = recordCodeMap(snap.notices.map((n) => n.id));
          const target = resolveNotice(id, active, codes);
          if (!target) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Notice not found.",
                nextStep: "Run bulletin.list to inspect active notice codes and IDs.",
              },
            };
          }
          const code = codes.get(target.id) ?? shortCodeOfId(target.id, codes);
          await ops.removeNotice(keyOfNotice(target));
          return {
            ok: true,
            data: {
              removed: true,
              id: target.id,
              code,
            },
          };
        } catch (err) {
          return fail(err, "Verify coordinator permissions and notice ID via bulletin.list, then retry.");
        }
      },
    },
  });
}

export type BulletinCommands = ReturnType<typeof bulletinCommands>;
