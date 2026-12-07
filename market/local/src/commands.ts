import { type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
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

interface LocalStatusOutput {
  readonly state: LocalChannelState;
  readonly available: boolean;
  readonly code: string;
  readonly spot: LocalSpot;
  readonly peerCount: number;
  readonly historyCount: number;
  readonly receivedCount: number;
}

interface LocalPeersOutput {
  readonly state: LocalChannelState;
  readonly code: string;
  readonly spot: LocalSpot;
  readonly peers: readonly LocalPeer[];
}

interface LocalHistoryOutput {
  readonly total: number;
  readonly entries: readonly LocalEntry[];
}

interface LocalReceivedItem extends LocalEntry {
  readonly available: boolean;
}

interface LocalReceiveOutput {
  readonly total: number;
  readonly items: readonly LocalReceivedItem[];
  readonly item?: LocalReceivedItem;
  readonly bytes?: Uint8Array;
}

interface LocalPlaceOutput {
  readonly code: string;
  readonly cell: string;
  readonly spot: LocalSpot;
}

interface LocalOpenOutput {
  readonly state: LocalChannelState;
  readonly code: string;
  readonly cell: string;
  readonly peers: readonly LocalPeer[];
}

interface LocalCloseOutput {
  readonly closed: boolean;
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

interface LocalSendRequest {
  readonly endpoint: string;
  readonly kind: "file" | "text";
  readonly name?: string;
  readonly mime?: string;
  readonly data: Uint8Array;
}

interface LocalCommandOps {
  available(): boolean;
  readNearby(): LocalNearbyState;
  readHistory(): Promise<readonly LocalEntry[]>;
  bodyOf(id: string): Uint8Array | undefined;
  openSession(input: { readonly code?: string; readonly cell?: string }): Promise<LocalOpenOutput>;
  closeSession(): void;
  setPlace(input: { readonly code?: string; readonly cell?: string; readonly spot?: LocalSpot }): Promise<LocalPlaceOutput>;
  sendFramed(req: LocalSendRequest): Promise<LocalSendOutput>;
}

const peerSchema = s.object({
  who: s.doc(s.string(), "Peer DID"),
  name: s.doc(s.string(), "Peer display name"),
  endpoint: s.doc(s.string(), "Peer encrypted transfer endpoint"),
  how: s.optional(s.doc(s.string(), "Discovery channel such as lan or geo")),
});

const entrySchema = s.object({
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
});

const receivedItemSchema = s.object({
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
  available: s.doc(s.boolean(), "True when the received payload bytes are still held in memory"),
});

interface LocalCommandArgs {
  readonly status: Readonly<Record<string, never>>;
  readonly peers: Readonly<Record<string, never>>;
  readonly history: {
    readonly dir?: "in" | "out";
    readonly kind?: "file" | "text";
    readonly limit?: number;
  };
  readonly receive: {
    readonly id?: string;
    readonly limit?: number;
  };
  readonly open: {
    readonly code?: string;
    readonly cell?: string;
    readonly lat?: number;
    readonly lng?: number;
  };
  readonly close: Readonly<Record<string, never>>;
  readonly place: {
    readonly code?: string;
    readonly cell?: string;
    readonly lat?: number;
    readonly lng?: number;
    readonly spot?: LocalSpot;
  };
  readonly send: {
    readonly to: string;
    readonly kind?: "file" | "text";
    readonly text?: string;
    readonly name?: string;
    readonly mime?: string;
    readonly data?: Uint8Array;
  };
}

interface LocalCommandRet {
  readonly status: LocalStatusOutput;
  readonly peers: LocalPeersOutput;
  readonly history: LocalHistoryOutput;
  readonly receive: LocalReceiveOutput;
  readonly open: LocalOpenOutput;
  readonly close: LocalCloseOutput;
  readonly place: LocalPlaceOutput;
  readonly send: LocalSendOutput;
}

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

export function localCommands(ops: LocalCommandOps) {
  return defineCommands<LocalCommandArgs, LocalCommandRet>({
    status: {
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
      async run(): Promise<ActionOutcome<LocalStatusOutput>> {
        const near = ops.readNearby();
        const history = await ops.readHistory();
        const receivedCount = history.filter((e) => e.dir === "in").length;
        return {
          ok: true,
          data: {
            state: near.state,
            available: ops.available(),
            code: near.code,
            spot: near.spot,
            peerCount: near.peers.length,
            historyCount: history.length,
            receivedCount,
          },
        };
      },
    },
    peers: {
      doc: "List currently visible nearby peers on the local encrypted transfer channel.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        state: s.oneOf("opening", "open", "none", "crowded"),
        code: s.string(),
        spot: s.oneOf("", "wait", "on", "none"),
        peers: s.array(peerSchema),
      }),
      async run(): Promise<ActionOutcome<LocalPeersOutput>> {
        const near = ops.readNearby();
        return {
          ok: true,
          data: {
            state: near.state,
            code: near.code,
            spot: near.spot,
            peers: near.peers,
          },
        };
      },
    },
    history: {
      doc: "List sent and received local transfer history stored on this device.",
      effect: "read",
      args: s.object({
        dir: s.optional(s.doc(s.oneOf("in", "out"), "Filter by direction (in or out)")),
        kind: s.optional(s.doc(s.oneOf("file", "text"), "Filter by payload kind (file or text)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of newest entries to return")),
      }),
      ret: s.object({
        total: s.int(),
        entries: s.array(entrySchema),
      }),
      async run(args): Promise<ActionOutcome<LocalHistoryOutput>> {
        let list = await ops.readHistory();
        if (args.dir) list = list.filter((e) => e.dir === args.dir);
        if (args.kind) list = list.filter((e) => e.kind === args.kind);
        const total = list.length;
        if (args.limit !== undefined) {
          list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
        }
        return { ok: true, data: { total, entries: list } };
      },
    },
    receive: {
      doc: "List received transfers or retrieve the in-memory bytes of a received transfer by ID.",
      effect: "read",
      args: s.object({
        id: s.optional(s.doc(s.string(64), "Received entry ID to fetch payload bytes for")),
        limit: s.optional(s.doc(s.int(), "Maximum number of received entries to return")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(receivedItemSchema),
        item: s.optional(receivedItemSchema),
        bytes: s.optional(s.bytes(LOCAL_MAX_BYTES)),
      }),
      errs: {
        not_found: "No received transfer matches the given ID.",
      },
      async run(args): Promise<ActionOutcome<LocalReceiveOutput>> {
        const incoming = (await ops.readHistory()).filter((e) => e.dir === "in");
        const toItem = (entry: LocalEntry): LocalReceivedItem => ({
          ...entry,
          available: ops.bodyOf(entry.id) !== undefined,
        });
        if (args.id !== undefined && args.id.trim() !== "") {
          const id = args.id.trim();
          const found = incoming.find((e) => e.id === id);
          if (!found) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "This file only lived in the tab that received it and is no longer available.",
                nextStep: "Run local.receive without --id to list available received transfers.",
              },
            };
          }
          const bytes = ops.bodyOf(found.id);
          const item = toItem(found);
          return {
            ok: true,
            data: {
              total: incoming.length,
              items: [item],
              item,
              ...(bytes !== undefined ? { bytes } : {}),
            },
          };
        }
        const slice = args.limit !== undefined ? incoming.slice(0, Math.max(0, Math.trunc(args.limit))) : incoming;
        return {
          ok: true,
          data: {
            total: incoming.length,
            items: slice.map(toItem),
          },
        };
      },
    },
    open: {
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
      async run(args): Promise<ActionOutcome<LocalOpenOutput>> {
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
    },
    close: {
      doc: "Close the active local nearby transfer session.",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        closed: s.boolean(),
      }),
      async run(): Promise<ActionOutcome<LocalCloseOutput>> {
        ops.closeSession();
        return { ok: true, data: { closed: true } };
      },
    },
    place: {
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
      async run(args): Promise<ActionOutcome<LocalPlaceOutput>> {
        const code = cleanCode(args.code);
        const cell = resolveCell(args.cell, args.lat, args.lng);
        const data = await ops.setPlace({
          ...(code !== undefined ? { code } : {}),
          ...(cell !== undefined ? { cell } : {}),
          ...(args.spot !== undefined ? { spot: args.spot } : {}),
        });
        return { ok: true, data };
      },
    },
    send: {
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
      async run(args): Promise<ActionOutcome<LocalSendOutput>> {
        const near = ops.readNearby();
        const endpoint = resolvePeerEndpoint(args.to, near.peers);
        const kind = args.kind ?? (args.data !== undefined ? "file" : "text");
        if (kind === "file") {
          const bytes = args.data;
          if (!bytes) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "data",
                retryable: false,
                messageKey: "File bytes are required when kind is file.",
                nextStep: "Pass Uint8Array bytes in --data when sending a file.",
              },
            };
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
          try {
            const data = await ops.sendFramed({
              endpoint,
              kind: "file",
              name: args.name ?? "file",
              mime: args.mime ?? "application/octet-stream",
              data: bytes,
            });
            return { ok: true, data };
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
        const text = args.text ?? "";
        if (text === "") {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Text is required when kind is text.",
              nextStep: "Pass non-empty --text to send.",
            },
          };
        }
        try {
          const data = await ops.sendFramed({
            endpoint,
            kind: "text",
            data: new TextEncoder().encode(text),
          });
          return { ok: true, data };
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
      },
    },
  });
}

export type LocalCommands = ReturnType<typeof localCommands>;
