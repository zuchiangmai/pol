import type { MaterialItem, PostSnapshot, UpsertExternalReceiptInput } from "../model.ts";

const BRIDGE_CHANNEL = "zupost-city-bridge";

interface ZuPostBridgeRpc {
  readonly readFile: (cid: string) => Promise<Uint8Array | undefined>;
  readonly upsertReceipt: (input: UpsertExternalReceiptInput) => Promise<{ readonly noteKey: string; readonly receiptCount: number }>;
  readonly loadTapeQuotes: (itemId: string) => Promise<
    readonly {
      readonly speaker: string;
      readonly timeMs: number;
      readonly timeLabel?: string;
      readonly text: string;
      readonly marked?: boolean;
    }[]
  >;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function mimeExtension(mime: string | undefined): string {
  if (!mime) return "jpg";
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("pdf")) return "pdf";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("quicktime")) return "mov";
  return "jpg";
}

function parseUpsertPayload(raw: unknown): UpsertExternalReceiptInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(raw));
  if (typeof obj.platform !== "string" || typeof obj.url !== "string") return null;
  const externalId = typeof obj.externalId === "string" ? obj.externalId : undefined;
  const draftId = typeof obj.draftId === "string" ? obj.draftId : undefined;
  const noteKey = typeof obj.noteKey === "string" ? obj.noteKey : undefined;
  const text = typeof obj.text === "string" ? obj.text : undefined;
  const eventId = typeof obj.eventId === "string" ? obj.eventId : undefined;
  const archiveDraft = typeof obj.archiveDraft === "boolean" ? obj.archiveDraft : undefined;
  const publishedAt = typeof obj.publishedAt === "number" ? obj.publishedAt : undefined;
  return {
    platform: obj.platform,
    url: obj.url,
    ...(externalId ? { externalId } : {}),
    ...(draftId ? { draftId } : {}),
    ...(noteKey ? { noteKey } : {}),
    ...(text ? { text } : {}),
    ...(eventId ? { eventId } : {}),
    ...(archiveDraft !== undefined ? { archiveDraft } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
  };
}

function mapMaterialForZuPost(item: MaterialItem, pool: "archive" | "private"): Readonly<Record<string, unknown>> {
  const mime = item.mime ?? item.fileMime ?? "image/jpeg";
  const ext = mimeExtension(mime);
  const cid = item.cid ?? item.fileCid;
  return {
    id: item.id,
    ref: item.ref,
    pool,
    kind: item.deck ? "deck" : item.kind,
    title: item.title,
    ...(item.eventRef ? { eventId: item.eventRef } : {}),
    ...(item.eventTitle ? { eventTitle: item.eventTitle } : {}),
    ...(item.channelRef ? { collectionId: item.channelRef } : {}),
    ...(item.channelTitle ? { collectionTitle: item.channelTitle } : {}),
    ...(item.deck?.pages !== undefined ? { deckPages: item.deck.pages } : {}),
    ...(item.inlineQuotes && item.inlineQuotes.length > 0 ? { inlineQuotes: item.inlineQuotes } : {}),
    ...(item.excerpt ? { excerpt: item.excerpt } : {}),
    ...(cid
      ? {
          asset: {
            cid,
            name: `${item.title || "media"}.${ext}`,
            mime,
            size: item.size ?? 0,
            ...(item.width !== undefined ? { width: item.width } : {}),
            ...(item.height !== undefined ? { height: item.height } : {}),
            origin: pool === "private" ? "pod" : "archive",
            fromRef: item.ref,
            source: { kind: "url", url: `/.well-known/pol-social/media/${cid}.${ext}` },
          },
        }
      : {}),
  };
}

function buildCityPayload(snap: PostSnapshot): Readonly<Record<string, unknown>> {
  const expectedHandles: Record<string, string> = {};
  for (const pl of snap.platforms) {
    const cityAcc = pl.accounts.find((a) => !a.broken && a.owner === "city") ?? pl.accounts.find((a) => !a.broken);
    const handle = cityAcc?.handle ?? pl.handle;
    if (handle) {
      expectedHandles[pl.platform] = handle;
      if (pl.platform === "x") expectedHandles["x-article"] = handle;
      if (pl.platform === "ins") expectedHandles.instagram = handle;
    }
  }
  const cityEntity = snap.entities?.[0];
  const meDid = snap.me ?? "";
  const archiveItems = (snap.archiveMaterials ?? []).map((m) => mapMaterialForZuPost(m, "archive"));
  const privateItems = (snap.privateMaterials ?? []).map((m) => mapMaterialForZuPost(m, "private"));
  return {
    session: {
      cityHost: typeof window !== "undefined" ? window.location.host : "zuchiangmai.com",
      cityDid: cityEntity?.key ?? "",
      viewerDid: meDid,
      activeEntityId: cityEntity ? `entity:${cityEntity.key}` : `me:${meDid}`,
      activeEntityKind: cityEntity ? "city" : "me",
      activeEntityName: cityEntity?.name || "ZuChiangMai",
      autoCredit: snap.materialPrefs?.autoCredit ?? true,
      expectedHandles,
    },
    materials: [...archiveItems, ...privateItems],
  };
}

export function attachZuPostBridge(
  readSnap: () => PostSnapshot,
  subscribeSnap: (fn: () => void) => () => void,
  rpc: ZuPostBridgeRpc,
): () => void {
  if (typeof window === "undefined") return () => {};

  const pushState = (): void => {
    const snap = readSnap();
    if (!snap.me && !(snap.entities && snap.entities.length > 0)) return;
    window.postMessage(
      {
        channel: BRIDGE_CHANNEL,
        direction: "from-city",
        type: "ZUPOST_CITY_STATE",
        payload: buildCityPayload(snap),
      },
      window.location.origin,
    );
  };

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.channel !== BRIDGE_CHANNEL || msg.direction !== "from-extension") {
      return;
    }
    if (msg.type === "ZUPOST_REQUEST_CITY_STATE") {
      pushState();
      return;
    }
    if (msg.type === "ZUPOST_READ_BLOB" && typeof msg.reqId === "string" && typeof msg.cid === "string") {
      void rpc
        .readFile(msg.cid)
        .then((bytes) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: true,
              data: { bytesBase64: bytes ? bytesToBase64(bytes) : "" },
            },
            window.location.origin,
          );
        })
        .catch((err) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: false,
              error: err instanceof Error ? err.message : "Couldn’t read file.",
            },
            window.location.origin,
          );
        });
      return;
    }
    if (msg.type === "ZUPOST_UPSERT_RECEIPT" && typeof msg.reqId === "string") {
      const p = parseUpsertPayload(msg.payload);
      if (!p) {
        window.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            direction: "from-city",
            type: "ZUPOST_RPC_RESULT",
            reqId: msg.reqId,
            ok: false,
            error: "Invalid receipt payload.",
          },
          window.location.origin,
        );
        return;
      }
      void rpc
        .upsertReceipt(p)
        .then((res) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: true,
              data: res,
            },
            window.location.origin,
          );
        })
        .catch((err) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: false,
              error: err instanceof Error ? err.message : "Couldn’t save receipt.",
            },
            window.location.origin,
          );
        });
    }
  };

  window.addEventListener("message", onMessage);
  window.addEventListener("zupost:ready", pushState);
  const unsub = subscribeSnap(pushState);
  pushState();

  return () => {
    window.removeEventListener("message", onMessage);
    window.removeEventListener("zupost:ready", pushState);
    unsub();
  };
}
