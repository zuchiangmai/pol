import {
  type ActionOutcome,
  type CommandData,
  type CommandDefinition,
  defineCommands,
  recordCodeMap,
  refused,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
  withInteraction,
} from "@pol/app-kit";
import type { Board, BoardNotice } from "./model.ts";
import { canWithdraw, NOTICE_MAX } from "./model.ts";

export interface PostNoticeInput {
  readonly text: string;
  readonly title?: string;
  readonly pinned?: boolean;
}

export interface BulletinCommandOps {
  readBoard(): Promise<Board>;
  canPost(author?: string): boolean;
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

function paginatePair<A, B>(
  firstAll: readonly A[],
  secondAll: readonly B[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly first: readonly A[]; readonly second: readonly B[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") {
    return { first: firstAll, second: secondAll };
  }
  const maxLen = Math.max(firstAll.length, secondAll.length);
  const start = parseCursorOffset(trimmed, maxLen);
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : maxLen;
  const first = cap === 0 ? [] : firstAll.slice(start, start + cap);
  const second = cap === 0 ? [] : secondAll.slice(start, start + cap);
  const hasMore = cap > 0 && (start + first.length < firstAll.length || start + second.length < secondAll.length);
  return {
    first,
    second,
    ...(hasMore ? { nextCursor: String(start + cap) } : {}),
  };
}

function serializeNotice(notice: BoardNotice, codes: ReadonlyMap<string, string>) {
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
  if (trimmed.includes("~")) return active.find((n) => n.id === trimmed);
  const byKey = active.filter((n) => keyOfNotice(n) === trimmed);
  if (byKey.length > 1) return;
  const bySlug = resolveRecordSlug(trimmed, active, (n) => n.id, undefined, codes);
  if (bySlug && byKey[0] && bySlug !== byKey[0]) return;
  return bySlug ?? byKey[0];
}

const forbiddenCoordinator = () =>
  refused(
    "forbidden",
    "Only coordinators can post notices.",
    undefined,
    "Sign in with a city coordinator identity before posting or withdrawing notices.",
  );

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

export function bulletinCommands(ops: BulletinCommandOps) {
  const defs = {
    list: cmd({
      doc: "List notices currently posted on the city bulletin board.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of notices to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
        by: s.optional(s.doc(s.string(128), "Filter notices by author DID")),
        search: s.optional(s.doc(s.string(256), "Filter notices containing this text")),
        includeArchived: s.optional(s.doc(s.boolean(), "Include archived notices (default true)")),
      }),
      ret: s.object({
        city: s.optional(citySchema),
        canPost: s.boolean(),
        residents: s.int(),
        notices: s.array(noticeSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry bulletin.list.",
      async run(args) {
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
        const page = paginateItems(list, args.limit, args.cursor, (n) => n.id);
        return {
          ok: true,
          data: {
            ...(snap.city ? { city: snap.city } : {}),
            canPost: snap.can,
            residents: snap.residents,
            notices: page.items.map((n) => serializeNotice(n, codes)),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    today: cmd({
      doc: "Return today's notices, events, and newly admitted resident count from local city state.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of notices and events to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        city: s.optional(citySchema),
        from: s.int(),
        to: s.int(),
        residents: s.int(),
        joined: s.int(),
        posted: s.int(),
        notices: s.array(noticeSchema),
        events: s.array(eventSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry bulletin.today.",
      async run(args) {
        const snap = await ops.readBoard();
        const codes = recordCodeMap(snap.notices.map((n) => n.id));
        const todays = snap.notices.filter((n) => n.at >= snap.today.from && n.at < snap.today.to).map((n) => serializeNotice(n, codes));
        const todayEvents = snap.today.events.map((e) => ({
          id: e.id,
          start: e.start,
          title: e.title,
          ...(e.tz !== undefined ? { tz: e.tz } : {}),
        }));
        const paged = paginatePair(todays, todayEvents, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            ...(snap.city ? { city: snap.city } : {}),
            from: snap.today.from,
            to: snap.today.to,
            residents: snap.residents,
            joined: snap.today.joined,
            posted: snap.today.posted,
            notices: paged.first,
            events: paged.second,
            ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
          },
        };
      },
    }),
    post: cmd({
      doc: "Post a new notice to the city bulletin board (coordinators only).",
      effect: "write",
      args: withInteraction(
        s.object({
          text: s.doc(s.string(NOTICE_MAX), "Notice body text"),
          title: s.optional(s.doc(s.text(80), "Optional notice title")),
          pinned: s.optional(s.doc(s.boolean(), "Pin notice on the board")),
        }),
        {
          action: "publish",
          previewKind: "editorial",
          submitLabel: "Post Notice",
          receiptRoute: "/bulletin",
          receiptLinkLabel: "Open Notices",
          editorial: {
            titleField: "title",
            bodyField: "text",
          },
          fields: {
            title: { control: "text", maxLength: 80, label: "Title" },
            text: { control: "textarea", maxLength: NOTICE_MAX, label: "Notice" },
            pinned: { control: "boolean", label: "Pinned" },
          },
        },
      ),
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
      nextStep: "Verify coordinator permissions and device storage, then retry bulletin.post.",
      async run(args) {
        const trimmed = args.text.trim();
        if (trimmed === "" || [...trimmed].length > NOTICE_MAX) {
          return refused(
            "invalid",
            "Notice text is required and must be at most 1000 characters.",
            "text",
            `Pass non-empty --text up to ${NOTICE_MAX} characters.`,
          );
        }
        if (!ops.canPost()) return forbiddenCoordinator();
        if (ops.cityDid() === "") {
          return refused(
            "not_found",
            "No city is selected on this device.",
            undefined,
            "Pass --city <did-or-url> or join a city before posting a notice.",
          );
        }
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
      },
    }),
    takeDown: cmd({
      doc: "Withdraw your own active notice by short code or full record ID (coordinators only).",
      effect: "write",
      args: withInteraction(
        s.object({
          id: s.doc(s.text(256), "Notice short code, record key, or full did~key ID"),
        }),
        {
          action: "cancel",
          previewKind: "summary",
          submitLabel: "Withdraw Notice",
          fields: {
            id: { control: "text", maxLength: 256, label: "Notice" },
          },
        },
      ),
      ret: s.object({
        removed: s.boolean(),
        id: s.string(),
        code: s.string(),
      }),
      errs: {
        forbidden: "Only coordinators can post notices.",
        not_found: "No active notice matches the given code or ID.",
      },
      nextStep: "Verify coordinator permissions and notice ID via bulletin.list, then retry.",
      async run({ id }) {
        if (!ops.canPost()) return forbiddenCoordinator();
        const snap = await ops.readBoard();
        const active = snap.notices.filter((n) => n.archived !== true);
        const codes = recordCodeMap(snap.notices.map((n) => n.id));
        const target = resolveNotice(id, active, codes);
        if (!target) {
          return refused("not_found", "Notice not found.", "id", "Run bulletin.list to inspect active notice codes and IDs.");
        }
        if (!canWithdraw(snap, target) || !ops.canPost(target.by)) {
          return refused("forbidden", "You can only withdraw your own notices.", "id", "Choose a notice you posted.");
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
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type BulletinCommands = ReturnType<typeof bulletinCommands>;
export type PostNoticeOutput = CommandData<BulletinCommands["post"]>;
export type TakeDownNoticeOutput = CommandData<BulletinCommands["takeDown"]>;
