import { type ActionOutcome, actionErrorOf, type CommandDefinition, defineCommands, refused, type Schema, s } from "@pol/app-kit";
import { geohash } from "./geohash.ts";
import {
  LOCAL_MAX_BYTES,
  LOCAL_MAX_MB,
  LOCAL_TEXT_MAX,
  type LocalChannelState,
  type LocalEntry,
  type LocalNearbyState,
  type LocalPeer,
  type LocalSpot,
} from "./model.ts";

interface LocalSendRequest {
  readonly endpoint: string;
  readonly kind: "file" | "text";
  readonly name?: string;
  readonly mime?: string;
  readonly data: Uint8Array;
}

interface LocalSendOutput {
  readonly id?: string;
  readonly via: string;
  readonly kind: "file" | "text";
  readonly size: number;
  readonly endpoint: string;
  readonly who?: string;
  readonly name?: string;
}

interface LocalCommandOps {
  available(): boolean;
  readNearby(): LocalNearbyState;
  readHistory(): Promise<readonly LocalEntry[]>;
  bodyOf(id: string): Uint8Array | undefined;
  openSession(input: { readonly code?: string; readonly cell?: string }): Promise<{
    readonly state: LocalChannelState;
    readonly code: string;
    readonly cell: string;
    readonly peers: readonly LocalPeer[];
  }>;
  closeSession(): void;
  setPlace(input: { readonly code?: string; readonly cell?: string; readonly spot?: LocalSpot }): Promise<{
    readonly code: string;
    readonly cell: string;
    readonly spot: LocalSpot;
  }>;
  sendFramed(req: LocalSendRequest): Promise<LocalSendOutput>;
}

const peerSchema = s.object({
  who: s.doc(s.string(), "Peer DID"),
  name: s.doc(s.string(), "Peer display name"),
  endpoint: s.doc(s.string(), "Peer encrypted transfer endpoint"),
  how: s.optional(s.doc(s.string(), "Discovery channel such as lan or geo")),
});

const entryFields = {
  id: s.string(),
  dir: s.oneOf("in", "out"),
  at: s.int(),
  who: s.string(),
  name: s.string(),
  kind: s.oneOf("file", "text"),
  file: s.string(),
  type: s.string(),
  size: s.int(),
  text: s.string(),
  via: s.string(),
};

const entrySchema = s.object(entryFields);

const receivedItemSchema = s.object({
  ...entryFields,
  available: s.doc(s.boolean(), "True when the received payload bytes are still held in memory"),
});

function cleanCode(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const digits = raw.replace(/\D/g, "").slice(0, 4);
  return digits.length === 4 ? digits : "";
}

function resolveCell(cell: string | undefined, lat: number | undefined, lng: number | undefined): string | undefined {
  if (cell !== undefined) return cell;
  if (lat !== undefined && lng !== undefined && Number.isFinite(lat) && Number.isFinite(lng)) {
    return geohash(lat, lng, 7);
  }
  return undefined;
}

function resolvePeerEndpoint(target: string, peers: readonly LocalPeer[]): string {
  const trimmed = target.trim();
  const byEndpoint = peers.find((p) => p.endpoint === trimmed);
  if (byEndpoint) return byEndpoint.endpoint;
  const byDid = peers.find((p) => p.who === trimmed);
  if (byDid) return byDid.endpoint;
  const handle = trimmed.replace(/^@+/, "").toLowerCase();
  if (handle !== "") {
    const byName = peers.find((p) => p.name.trim().toLowerCase() === handle);
    if (byName) return byName.endpoint;
  }
  return trimmed;
}

async function runSend(ops: LocalCommandOps, req: LocalSendRequest): Promise<ActionOutcome<LocalSendOutput>> {
  try {
    return { ok: true, data: await ops.sendFramed(req) };
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && (err as { code?: unknown }).code === "closed" ? "unavailable" : "external_failed";
    return {
      ok: false,
      error: {
        code,
        retryable: true,
        messageKey: code === "unavailable" ? "The same-network service is off." : "Couldn’t send.",
        nextStep: code === "unavailable" ? "Run local.open before sending." : "Verify peer connectivity and retry local.send.",
      },
    };
  }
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

function paginate<T>(
  all: readonly T[],
  args: { readonly limit?: number; readonly cursor?: string },
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { items: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => keyOf(item) === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + items.length >= all.length) return { items };
  const last = items.at(-1);
  const key = last !== undefined ? keyOf(last) : "";
  const nextCursor = key !== "" && all.filter((item) => keyOf(item) === key).length === 1 ? key : String(start + items.length);
  return { items, nextCursor };
}

export function localCommands(ops: LocalCommandOps) {
  const defs = {
    status: cmd({
      doc: "Return local nearby transfer channel state, peer count, and history counts offline.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        state: s.oneOf("opening", "open", "none", "crowded"),
        available: s.boolean(),
        code: s.string(),
        spot: s.oneOf("", "wait", "on", "none"),
        peerCount: s.int(),
        historyCount: s.int(),
        receivedCount: s.int(),
      }),
      async run() {
        const near = ops.readNearby();
        const history = await ops.readHistory();
        return {
          ok: true,
          data: {
            state: near.state,
            available: ops.available(),
            code: near.code,
            spot: near.spot,
            peerCount: near.peers.length,
            historyCount: history.length,
            receivedCount: history.filter((e) => e.dir === "in").length,
          },
        };
      },
    }),
    peers: cmd({
      doc: "List currently visible nearby peers on the local encrypted transfer channel.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        state: s.oneOf("opening", "open", "none", "crowded"),
        code: s.string(),
        spot: s.oneOf("", "wait", "on", "none"),
        peers: s.array(peerSchema, Number.MAX_SAFE_INTEGER),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        const near = ops.readNearby();
        const page = paginate(near.peers, args, (p) => p.endpoint);
        return {
          ok: true,
          data: {
            state: near.state,
            code: near.code,
            spot: near.spot,
            peers: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    history: cmd({
      doc: "List sent and received local transfer history stored on this device.",
      effect: "read",
      args: s.object({
        dir: s.optional(s.doc(s.oneOf("in", "out"), "Filter by direction (in or out)")),
        kind: s.optional(s.doc(s.oneOf("file", "text"), "Filter by payload kind (file or text)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of newest entries to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        entries: s.array(entrySchema, Number.MAX_SAFE_INTEGER),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        let list = await ops.readHistory();
        if (args.dir) list = list.filter((e) => e.dir === args.dir);
        if (args.kind) list = list.filter((e) => e.kind === args.kind);
        const total = list.length;
        const page = paginate(list, args, (e) => e.id);
        return {
          ok: true,
          data: {
            total,
            entries: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    receive: cmd({
      doc: "List received transfers or retrieve the in-memory bytes of a received transfer by ID.",
      effect: "read",
      args: s.object({
        id: s.optional(s.doc(s.string(64), "Received entry ID to fetch payload bytes for")),
        limit: s.optional(s.doc(s.int(), "Maximum number of received entries to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(receivedItemSchema, Number.MAX_SAFE_INTEGER),
        item: s.optional(receivedItemSchema),
        bytes: s.optional(s.bytes(LOCAL_MAX_BYTES)),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "No received transfer matches the given ID.",
      },
      async run(args) {
        const incoming = (await ops.readHistory()).filter((e) => e.dir === "in");
        const toItem = (entry: LocalEntry) => ({ ...entry, available: ops.bodyOf(entry.id) !== undefined });
        let item: ReturnType<typeof toItem> | undefined;
        let bytes: Uint8Array | undefined;
        let items: readonly ReturnType<typeof toItem>[];
        let nextCursor: string | undefined;
        if (args.id !== undefined && args.id.trim() !== "") {
          const id = args.id.trim();
          const found = incoming.find((e) => e.id === id);
          if (!found) {
            return refused(
              "not_found",
              "This file only lived in the tab that received it and is no longer available.",
              "id",
              "Run local.receive without --id to list available received transfers.",
            );
          }
          bytes = ops.bodyOf(found.id);
          item = toItem(found);
          items = [item];
        } else {
          const page = paginate(incoming, args, (e) => e.id);
          items = page.items.map(toItem);
          nextCursor = page.nextCursor;
        }
        return {
          ok: true,
          data: {
            total: incoming.length,
            items,
            ...(item !== undefined ? { item } : {}),
            ...(bytes !== undefined ? { bytes } : {}),
            ...(nextCursor !== undefined ? { nextCursor } : {}),
          },
        };
      },
    }),
    open: cmd({
      doc: "Open the local end-to-end encrypted nearby discovery session.",
      effect: "write",
      args: s.object({
        code: s.optional(s.doc(s.string(16), "Optional 4-digit pairing code")),
        cell: s.optional(s.doc(s.string(16), "Optional 7-char geohash cell")),
        lat: s.optional(s.doc(s.number(), "Optional latitude to geohash into a cell")),
        lng: s.optional(s.doc(s.number(), "Optional longitude to geohash into a cell")),
      }),
      ret: s.object({
        state: s.oneOf("opening", "open", "none", "crowded"),
        code: s.string(),
        cell: s.string(),
        peers: s.array(peerSchema),
      }),
      errs: {
        unavailable: "The same-network service is off.",
        conflict: "Too many people on this network have Nearby open. Try again later.",
      },
      async run(args) {
        try {
          const code = cleanCode(args.code);
          const cell = resolveCell(args.cell, args.lat, args.lng);
          const data = await ops.openSession({
            ...(code !== undefined ? { code } : {}),
            ...(cell !== undefined ? { cell } : {}),
          });
          return { ok: true, data };
        } catch (err) {
          const word = typeof err === "object" && err !== null ? (err as { word?: unknown }).word : undefined;
          if (word === "crowded") {
            return {
              ok: false,
              error: {
                code: "conflict",
                retryable: true,
                messageKey: "Too many people on this network have Nearby open. Try again later.",
                nextStep: "Retry local.open later or use a 4-digit pairing code.",
              },
            };
          }
          const base = actionErrorOf(err);
          return {
            ok: false,
            error: {
              ...base,
              code: "unavailable",
              messageKey: "The same-network service is off.",
              nextStep: "Enable nearby transport on this device and retry local.open.",
            },
          };
        }
      },
    }),
    close: cmd({
      doc: "Close the active local nearby transfer session.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ closed: s.boolean() }),
      async run() {
        ops.closeSession();
        return { ok: true, data: { closed: true } };
      },
    }),
    place: cmd({
      doc: "Update the 4-digit pairing code and optional location geohash cell on the nearby session.",
      effect: "write",
      args: s.object({
        code: s.optional(s.doc(s.string(16), "4-digit pairing code or empty string to clear")),
        cell: s.optional(s.doc(s.string(16), "Geohash cell string")),
        lat: s.optional(s.doc(s.number(), "Latitude to geohash into a 7-char cell")),
        lng: s.optional(s.doc(s.number(), "Longitude to geohash into a 7-char cell")),
        spot: s.optional(s.doc(s.oneOf("", "wait", "on", "none"), "Geolocation state indicator")),
      }),
      ret: s.object({
        code: s.string(),
        cell: s.string(),
        spot: s.oneOf("", "wait", "on", "none"),
      }),
      async run(args) {
        const code = cleanCode(args.code);
        const cell = resolveCell(args.cell, args.lat, args.lng);
        return {
          ok: true,
          data: await ops.setPlace({
            ...(code !== undefined ? { code } : {}),
            ...(cell !== undefined ? { cell } : {}),
            ...(args.spot !== undefined ? { spot: args.spot } : {}),
          }),
        };
      },
    }),
    send: cmd({
      doc: "Send end-to-end encrypted text or binary bytes to a nearby peer by endpoint, DID, or name.",
      effect: "write",
      args: s.object({
        to: s.doc(s.text(512), "Target peer endpoint, DID, or @name"),
        kind: s.optional(s.doc(s.oneOf("file", "text"), "Transfer payload kind (inferred when omitted)")),
        text: s.optional(s.doc(s.string(LOCAL_TEXT_MAX), "Text message body when kind is text")),
        name: s.optional(s.doc(s.string(200), "File name when kind is file")),
        mime: s.optional(s.doc(s.string(200), "MIME type when kind is file")),
        data: s.optional(s.doc(s.bytes(LOCAL_MAX_BYTES + 1), "Binary file bytes (Uint8Array) when kind is file")),
      }),
      ret: s.object({
        id: s.optional(s.string()),
        via: s.string(),
        kind: s.oneOf("file", "text"),
        size: s.int(),
        endpoint: s.string(),
        who: s.optional(s.string()),
        name: s.optional(s.string()),
      }),
      errs: {
        invalid: "Payload is empty or exceeds the 60 MB single-transfer limit.",
        unavailable: "Nearby transfer session is not open.",
        external_failed: "Couldn’t send.",
      },
      async run(args) {
        const endpoint = resolvePeerEndpoint(args.to, ops.readNearby().peers);
        const kind = args.kind ?? (args.data !== undefined ? "file" : "text");
        if (kind === "file") {
          const bytes = args.data;
          if (!bytes) {
            return refused(
              "invalid",
              "File bytes are required when kind is file.",
              "data",
              "Pass Uint8Array bytes in --data when sending a file.",
            );
          }
          if (bytes.byteLength > LOCAL_MAX_BYTES) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "data",
                retryable: false,
                messageKey: "“{name}” is too large. You can send up to {n} MB at a time.",
                messageValues: { name: args.name ?? "file", n: LOCAL_MAX_MB },
                nextStep: `Send a file of at most ${LOCAL_MAX_MB} MB.`,
              },
            };
          }
          return runSend(ops, {
            endpoint,
            kind: "file",
            name: args.name ?? "file",
            mime: args.mime ?? "application/octet-stream",
            data: bytes,
          });
        }
        const text = args.text ?? "";
        if (text === "") {
          return refused("invalid", "Text is required when kind is text.", "text", "Pass non-empty --text to send.");
        }
        return runSend(ops, { endpoint, kind: "text", data: new TextEncoder().encode(text) });
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type LocalCommands = ReturnType<typeof localCommands>;
