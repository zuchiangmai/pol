import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { extname, isAbsolute } from "node:path";
import {
  isJsonRpcRequest,
  type JsonRpcMessage,
  LATEST_PROTOCOL_VERSION,
  type Tool as McpTool,
  type McpTransport,
} from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import type { MadeBlobs, PersonStore, Storage } from "@pol/host";
import type { DemosDeviceWorkRecord, DeviceWorkResult, McpConnectorSpec } from "@pol/srv-demos";
import { isWho, operatedCity, verifyStoredPass } from "@pol/svc-kit";
import {
  argsOf,
  asHeader,
  bodyCid,
  CAP_GRANT_TYPE,
  Cid,
  DRISL,
  decode,
  fromHex,
  fromJson,
  type Header,
  isKey,
  isType,
  type PassGrant,
  passAllowsCall,
  recordCid,
  toJson,
  type Value,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import type { Context } from "cordis";

export interface DemosWireContext {
  readonly ownerId: string;
  readonly askerId: string;
  readonly forOwner: boolean;
  readonly botId: string;
  readonly threadId: string;
  readonly agentDid: string;
  readonly hasLocalGrant: boolean;
}

export interface RegisteredPluginTool {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: Record<string, unknown>;
  readonly readOnly?: boolean;
  execute(args: Record<string, unknown>, wireCtx: DemosWireContext): Promise<unknown>;
}

const READING_CALLS = new Set([
  "check",
  "describe",
  "directory",
  "entries",
  "get",
  "health",
  "info",
  "inspect",
  "list",
  "progress",
  "query",
  "read",
  "receipt",
  "search",
  "snapshot",
  "state",
  "status",
  "view",
]);
const READING_ENDINGS = /-(?:get|list|read|state|status|view)$/;
const SOCIAL_READS = ["queue", "replies", "keys"];
const READING_CALLS_OF: Readonly<Record<string, readonly string[]>> = {
  agent: ["bot-home", "checkpoints"],
  bsky: SOCIAL_READS,
  demos: ["artifacts-content", "devices-pending", "threads-subscribe"],
  echo: ["job"],
  farcaster: SOCIAL_READS,
  fb: SOCIAL_READS,
  geo: ["find"],
  ins: SOCIAL_READS,
  link: ["card"],
  quota: ["ai-budgets", "ai-usage", "overview", "people", "person", "preview-ai-budget"],
  sola: ["event", "group", "pull", "search-groups", "user-groups"],
  threads: SOCIAL_READS,
  x: SOCIAL_READS,
};
const PERSON_ONLY_CALLS = new Set(["agent/approve", "agent/pass-grant", "demos/approve", "demos/pass-grant", "demos/devices-submit"]);

export const INTERNAL_UI_SERVICES = new Set(["agent", "demos"]);

function isCanvasSignedContentType(type: string): boolean {
  const clean = type.trim();
  return clean === "arc/article" || clean === "arc/item" || clean.startsWith("post/");
}

function guessBlobMime(relPath: string): string {
  const ext = extname(relPath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".json") return "application/json";
  if (ext === ".md") return "text/markdown";
  if (ext === ".txt") return "text/plain";
  return "application/octet-stream";
}

function onlyReads(service: string, call: string): boolean {
  return READING_CALLS.has(call) || READING_ENDINGS.test(call) || READING_CALLS_OF[service]?.includes(call) === true;
}

export function isPrivateRecordType(type: string): boolean {
  return type === "priv" || type.startsWith("priv/");
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !Cid.isCid(v);
}

function isValueMap(v: Value | undefined): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !Cid.isCid(v);
}

export function readBodyMap(storage: Storage, store: PersonStore, header: Header): ValueMap | undefined {
  if (header.body === null || header.body.codec !== DRISL) return undefined;
  const bytes = store.getBody(header.body) ?? storage.catalog.anyBody(header.body);
  if (!bytes || !header.body.matches(bytes)) return undefined;
  try {
    const decoded = decode(bytes);
    return isValueMap(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

export function toJsonValue(value: unknown): unknown {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value.toString();
  }
  if (Cid.isCid(value)) return { $link: value.toString() };
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (Array.isArray(value)) return value.map((item) => toJsonValue(item));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = toJsonValue(v);
    }
    return out;
  }
  return String(value);
}

function mapFromJson(json: unknown): ValueMap {
  const value = fromJson(json);
  if (!isValueMap(value)) throw new Error("Expected a map object");
  return value;
}

function passAuthorizesRecordType(grant: PassGrant, recordType: string): boolean {
  const slash = recordType.indexOf("/");
  if (slash > 0 && recordType.indexOf("/", slash + 1) === -1) {
    const prefix = recordType.slice(0, slash);
    const suffix = recordType.slice(slash + 1);
    if (passAllowsCall(grant, prefix, suffix)) return true;
  }
  if (
    recordType === "arc/article" &&
    (passAllowsCall(grant, "agent", "publish-article") || passAllowsCall(grant, "demos", "publish-article"))
  ) {
    return true;
  }
  if (
    recordType === "arc/item" &&
    (passAllowsCall(grant, "agent", "publish-archive") || passAllowsCall(grant, "demos", "publish-archive"))
  ) {
    return true;
  }
  if (
    recordType === "notice/post" &&
    (passAllowsCall(grant, "agent", "publish-notice") || passAllowsCall(grant, "demos", "publish-notice"))
  ) {
    return true;
  }
  return passAllowsCall(grant, "records", "publish") || passAllowsCall(grant, "city", "records-publish");
}

function findAuthorizingPass(
  ctx: Context,
  city: string,
  { ownerId: ownerDid, askerId: askerDid, agentDid }: DemosWireContext,
  explicitCapRaw: string | undefined,
  predicate: (grant: PassGrant) => boolean,
): PassGrant | undefined {
  const storage = ctx.records.storage;
  const nowMs = Math.trunc(storage.now());
  const allowedGivers = new Set<string>([ownerDid, askerDid]);
  if (ownerDid === city || isWho(ctx, city, ownerDid, "coordinator") || isWho(ctx, city, askerDid, "coordinator")) {
    allowedGivers.add(city);
  }
  if (explicitCapRaw) {
    try {
      const capCid = Cid.parse(explicitCapRaw);
      const checked = verifyStoredPass(storage, city, agentDid, capCid, nowMs);
      if (checked.ok && allowedGivers.has(checked.giver) && predicate(checked.grant)) return checked.grant;
    } catch {}
    return undefined;
  }
  for (const store of storage.holders({ type: CAP_GRANT_TYPE })) {
    if (!allowedGivers.has(store.did)) continue;
    for (const p of store.paths()) {
      if (p.type !== CAP_GRANT_TYPE) continue;
      const held = store.current(CAP_GRANT_TYPE, p.key);
      if (!held) continue;
      const checked = verifyStoredPass(storage, city, agentDid, held.cid, nowMs);
      if (checked.ok && predicate(checked.grant)) return checked.grant;
    }
  }
  return undefined;
}

const GOVERNING_TYPES = /^(?:cap|city|site\/grant|site\/revoke)(?:\/|$)/;

interface ToolAnswer {
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
  readonly text: string;
}

function needsOwner(ask: {
  readonly summary: string;
  readonly payload: Record<string, unknown>;
  readonly args?: Record<string, unknown>;
  readonly signature?: boolean;
}): ToolAnswer {
  const structuredContent = { requiresDeviceWork: ask };
  return { structuredContent, text: JSON.stringify(structuredContent, null, 2) };
}

function lookupMemberProfile(storage: Storage, did: string): { handle?: string; name?: string } {
  const store = storage.existing(did);
  if (!store) return {};
  let handle: string | undefined;
  let displayName: string | undefined;
  for (const p of store.paths()) {
    if (p.type === "garden/name" && !handle) {
      const held = store.current(p.type, p.key);
      if (held && held.header.body !== null) {
        const body = readBodyMap(storage, store, held.header);
        if (typeof body?.name === "string" && body.name.trim()) handle = body.name.trim();
        else if (p.key.trim()) handle = p.key.trim();
      }
    } else if (p.type === "site/card" && !displayName) {
      const held = store.current(p.type, p.key);
      if (held && held.header.body !== null) {
        const body = readBodyMap(storage, store, held.header);
        if (typeof body?.name === "string" && body.name.trim()) displayName = body.name.trim();
        else if (typeof body?.title === "string" && body.title.trim()) displayName = body.title.trim();
      }
    }
  }
  return {
    ...(handle !== undefined ? { handle } : {}),
    ...(displayName !== undefined ? { name: displayName } : {}),
  };
}

function extractWireContext(rawArgs: Record<string, unknown>): { args: Record<string, unknown>; wireCtx: DemosWireContext } {
  const { _demosContext, ...cleanArgs } = rawArgs;
  const wc = isPlainObject(_demosContext) ? _demosContext : {};
  if (typeof wc.ownerId !== "string" || !wc.ownerId || typeof wc.askerId !== "string" || !wc.askerId) {
    throw new Error("This call does not say whose Bot makes it and for whom.");
  }
  return {
    args: cleanArgs,
    wireCtx: {
      ownerId: wc.ownerId,
      askerId: wc.askerId,
      forOwner: wc.forOwner === true,
      botId: typeof wc.botId === "string" && wc.botId ? wc.botId : "demos",
      threadId: typeof wc.threadId === "string" ? wc.threadId : "",
      agentDid: typeof wc.agentDid === "string" ? wc.agentDid : "",
      hasLocalGrant: wc.hasLocalGrant === true,
    },
  };
}

export function createPolMcpConnector(opts: {
  ctx: Context;
  serviceName: string;
  pluginTools: Map<string, RegisteredPluginTool>;
  blobsStore?: MadeBlobs;
  stageFile?: (wireCtx: DemosWireContext, path: string, bytes: Uint8Array) => void;
  readFile?: (wireCtx: DemosWireContext, path: string) => Uint8Array;
}): McpConnectorSpec {
  const { ctx, serviceName, pluginTools, blobsStore, stageFile, readFile } = opts;

  const resolveCity = (override?: unknown): string => {
    if (typeof override === "string" && override.trim()) return override.trim();
    return operatedCity(ctx, serviceName);
  };

  const buildToolsList = (): McpTool[] => {
    const baseTools: McpTool[] = [
      {
        name: "records_query",
        description:
          "Query active Zu records on the city host across an author DID or all holders (e.g. type: 'ev/event', 'arc/article', 'arc/item', 'site/work', 'site/card', 'city/role', 'feed/post', 'notice/post').",
        inputSchema: {
          type: "object",
          properties: {
            byDid: { type: "string" },
            to: { type: "string" },
            type: { type: "string" },
            key: { type: "string" },
            keyPrefix: { type: "string" },
            query: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "blobs_read",
        description:
          "Read content-addressed Zu blob bytes by CID (e.g. transcript, caption, markdown, PDF deck, or photo blobs referenced in arc/tr, arc/deck, arc/item, arc/article, or feed/post). Pass stageToPath (e.g. 'inputs/deck.pdf') to stage large binary PDFs/audio directly into your workspace.",
        inputSchema: {
          type: "object",
          properties: {
            cid: { type: "string" },
            maxBytes: { type: "integer", minimum: 1, maximum: 2097152 },
            offset: { type: "integer", minimum: 0 },
            encoding: { type: "string", enum: ["utf8", "base64"] },
            stageToPath: { type: "string" },
          },
          required: ["cid"],
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "blobs_put",
        description:
          "Store a workspace file (e.g. rendered slide PNG or manuscript JSON) into content-addressed Zu blobs and return its CID, MIME type, and byte size.",
        inputSchema: {
          type: "object",
          properties: {
            workspacePath: { type: "string" },
            mime: { type: "string" },
          },
          required: ["workspacePath"],
        },
        annotations: { readOnlyHint: false },
      },
      {
        name: "roles_list",
        description: "List city role holders (coordinators and residents) with their DIDs, handles, and main Bot IDs.",
        inputSchema: {
          type: "object",
          properties: {
            role: { type: "string", enum: ["coordinator", "resident"] },
            city: { type: "string" },
          },
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "services_list",
        description: "List available Pol city host services (stt, venue, social, art, link, workflow) and their calls.",
        inputSchema: {
          type: "object",
          properties: {
            city: { type: "string" },
          },
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "records_publish",
        description:
          "Publish a Zu record ({ type, key?, body }). For a person's Bot it puts a card before the owner, who signs on their own device. For a city's Bot the city signs, once a coordinator approves or a pass allows it.",
        inputSchema: {
          type: "object",
          properties: {
            type: { type: "string" },
            key: { type: "string" },
            body: { type: "object" },
            to: { type: "string" },
            cap: { type: "string" },
          },
          required: ["type", "body"],
        },
        annotations: { readOnlyHint: false },
      },
      {
        name: "service_call",
        description:
          "Invoke any Pol city host service (e.g. stt, venue, social, art, workflow). A call that only reads runs at once; any other needs a pass, a grant or the owner's approval. Set requiresApproval: true to ask the owner even so.",
        inputSchema: {
          type: "object",
          properties: {
            service: { type: "string" },
            call: { type: "string" },
            arguments: { type: "object" },
            city: { type: "string" },
            requiresApproval: { type: "boolean" },
            cap: { type: "string" },
          },
          required: ["service", "call"],
        },
        annotations: { readOnlyHint: false },
      },
    ];
    for (const pt of pluginTools.values()) {
      baseTools.push({
        name: `plugin_${pt.name}`,
        description: pt.description ?? `Plugin tool ${pt.name}`,
        inputSchema: (pt.parameters ?? { type: "object" }) as McpTool["inputSchema"],
        annotations: { readOnlyHint: pt.readOnly !== false },
      });
    }
    return baseTools;
  };

  const executeTool = async (toolName: string, rawArgs: Record<string, unknown>): Promise<ToolAnswer> => {
    let defaultCity = "";
    try {
      defaultCity = resolveCity();
    } catch {}
    const { args, wireCtx } = extractWireContext(rawArgs);

    if (toolName === "records_query") {
      const storage = ctx.records.storage;
      storage.releaseHeldBack(Math.trunc(storage.now()));
      const byDid = typeof args.byDid === "string" && args.byDid.trim() ? args.byDid.trim() : undefined;
      const toFilter = typeof args.to === "string" && args.to.trim() ? args.to.trim() : undefined;
      const typeFilter = typeof args.type === "string" && args.type.trim() ? args.type.trim() : undefined;
      const exactKey = typeof args.key === "string" && args.key.trim() ? args.key.trim() : undefined;
      const keyPrefix = typeof args.keyPrefix === "string" && args.keyPrefix.length > 0 ? args.keyPrefix : undefined;
      const textQuery = typeof args.query === "string" && args.query.trim() ? args.query.trim().toLowerCase() : undefined;
      const rawLimit = args.limit !== undefined ? Number(args.limit) : 25;
      const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 25));

      const stores: PersonStore[] = byDid
        ? (() => {
            const single = storage.existing(byDid);
            return single ? [single] : [];
          })()
        : typeFilter
          ? storage.holders({ type: typeFilter })
          : storage.stores();

      const matched: {
        cid: string;
        by: string;
        to?: string;
        type: string;
        key: string;
        at: number;
        body: unknown;
      }[] = [];

      for (const store of stores) {
        for (const p of store.paths()) {
          if (typeFilter && p.type !== typeFilter) continue;
          if (exactKey && p.key !== exactKey) continue;
          if (keyPrefix && !p.key.startsWith(keyPrefix)) continue;
          if (isPrivateRecordType(p.type) && !(wireCtx.forOwner && store.did === wireCtx.ownerId)) continue;
          const held = store.current(p.type, p.key);
          if (!held || held.header.body === null) continue;
          if (toFilter && held.header.to !== toFilter) continue;
          if (!byDid && !toFilter && defaultCity && held.header.to && held.header.to !== defaultCity && held.header.by !== defaultCity) {
            continue;
          }
          const decodedBody = readBodyMap(storage, store, held.header);
          const jsonBody = decodedBody ? toJsonValue(decodedBody) : {};
          if (textQuery) {
            const haystack = `${held.header.by}\n${held.header.type}\n${held.header.key}\n${JSON.stringify(jsonBody)}`.toLowerCase();
            if (!haystack.includes(textQuery)) continue;
          }
          matched.push({
            cid: held.cid.toString(),
            by: held.header.by,
            ...(held.header.to !== undefined ? { to: held.header.to } : {}),
            type: held.header.type,
            key: held.header.key,
            at: Number(held.header.at),
            body: jsonBody,
          });
        }
      }
      matched.sort((a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
      const items = matched.slice(0, limit);
      const payload = { _untrusted: true, count: items.length, totalMatched: matched.length, items };
      return { structuredContent: payload, text: JSON.stringify(payload, null, 2) };
    }

    if (toolName === "blobs_read") {
      const cidRaw = typeof args.cid === "string" ? args.cid.trim() : "";
      if (!cidRaw) return { isError: true, text: "cid is required." };
      let parsedCid: Cid;
      try {
        parsedCid = Cid.parse(cidRaw);
      } catch {
        return { isError: true, text: `Invalid blob CID: ${cidRaw}` };
      }
      const opened = await ctx.records.openBlob(parsedCid);
      if (!opened) {
        return { isError: true, text: `Blob not held on this city host: ${cidRaw}` };
      }
      try {
        const stageRaw = typeof args.stageToPath === "string" ? args.stageToPath.trim() : "";
        let stagedPath: string | undefined;
        if (stageRaw) {
          if (!stageFile) {
            return { isError: true, text: "Workspace staging is unavailable on this connector." };
          }
          const cleanRel = stageRaw
            .replace(/^\/workspace\/bots\/[^/]+\/+/, "")
            .replace(/^\/workspace\/+/, "")
            .replace(/^(?:\.\/)+/, "");
          if (!cleanRel || isAbsolute(cleanRel) || cleanRel.split("/").includes("..")) {
            return { isError: true, text: `Invalid stageToPath: ${stageRaw}` };
          }
          const fullBuf = Buffer.alloc(opened.size);
          let copied = 0;
          while (copied < opened.size) {
            const r = await opened.file.read(fullBuf, copied, opened.size - copied, copied);
            if (r.bytesRead === 0) break;
            copied += r.bytesRead;
          }
          stageFile(wireCtx, cleanRel, fullBuf.subarray(0, copied));
          stagedPath = cleanRel;
          if (args.maxBytes === undefined && args.encoding === undefined && opened.size > 262_144) {
            const stagedOnly = {
              _untrusted: true,
              cid: cidRaw,
              totalBytes: opened.size,
              stagedPath,
            };
            return { structuredContent: stagedOnly, text: JSON.stringify(stagedOnly, null, 2) };
          }
        }

        const rawMax = args.maxBytes !== undefined ? Number(args.maxBytes) : 131_072;
        const maxBytes = Math.max(1, Math.min(2_097_152, Number.isFinite(rawMax) ? Math.trunc(rawMax) : 131_072));
        const rawOffset = args.offset !== undefined ? Number(args.offset) : 0;
        const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0);
        const sliceLen = Math.max(0, Math.min(maxBytes, opened.size - offset));
        const buf = Buffer.alloc(sliceLen);
        let readBytes = 0;
        while (readBytes < sliceLen) {
          const r = await opened.file.read(buf, readBytes, sliceLen - readBytes, offset + readBytes);
          if (r.bytesRead === 0) break;
          readBytes += r.bytesRead;
        }
        const encoding = args.encoding === "base64" ? "base64" : "utf8";
        const content = encoding === "base64" ? buf.subarray(0, readBytes).toString("base64") : buf.subarray(0, readBytes).toString("utf8");
        const payload = {
          _untrusted: true,
          cid: cidRaw,
          totalBytes: opened.size,
          offset,
          readBytes,
          truncated: offset + readBytes < opened.size,
          encoding,
          ...(stagedPath ? { stagedPath } : {}),
          content,
        };
        return { structuredContent: payload, text: JSON.stringify(payload, null, 2) };
      } finally {
        await opened.file.close();
      }
    }

    if (toolName === "blobs_put") {
      const workspacePath = typeof args.workspacePath === "string" ? args.workspacePath.trim() : "";
      if (!workspacePath || isAbsolute(workspacePath) || workspacePath.includes("..")) {
        return { isError: true, text: "workspacePath must be a clean relative workspace path." };
      }
      if (!blobsStore || !readFile) {
        return { isError: true, text: "Blob storage is not available on this host." };
      }
      let bytes: Uint8Array;
      try {
        bytes = readFile(wireCtx, workspacePath);
      } catch (err) {
        return { isError: true, text: err instanceof Error ? err.message : `Unable to read workspace file: ${workspacePath}` };
      }
      const mime = typeof args.mime === "string" && args.mime.trim() ? args.mime.trim() : guessBlobMime(workspacePath);
      const cid = blobsStore.put(bytes, Math.trunc(ctx.records.storage.now()));
      const payload = { ok: true, cid: cid.toString(), mime, size: bytes.byteLength, workspacePath };
      return { structuredContent: payload, text: JSON.stringify(payload, null, 2) };
    }

    if (toolName === "roles_list") {
      const targetCity = resolveCity(args.city);
      const roleFilter = args.role === "coordinator" || args.role === "resident" ? args.role : undefined;
      const cityState = ctx.cities.state(targetCity);
      const storage = ctx.records.storage;
      const members: {
        did: string;
        mainBotId: string;
        roles: ("coordinator" | "resident")[];
        handle?: string;
        name?: string;
      }[] = [];
      const candidateDids = new Set<string>([...cityState.roles.keys(), ...(cityState.residents ?? [])]);
      for (const did of candidateDids) {
        const isCoord = isWho(ctx, targetCity, did, "coordinator");
        const isRes = isWho(ctx, targetCity, did, "resident");
        if (!isCoord && !isRes) continue;
        if (roleFilter === "coordinator" && !isCoord) continue;
        if (roleFilter === "resident" && !isRes) continue;
        const roles: ("coordinator" | "resident")[] = [];
        if (isCoord) roles.push("coordinator");
        if (isRes) roles.push("resident");
        const profile = lookupMemberProfile(storage, did);
        members.push({
          did,
          mainBotId: "demos",
          roles,
          ...(profile.handle !== undefined ? { handle: profile.handle } : {}),
          ...(profile.name !== undefined ? { name: profile.name } : {}),
        });
      }
      const payload = { _untrusted: false, city: targetCity, members, dids: members.map((m) => m.did) };
      return { structuredContent: payload, text: JSON.stringify(payload, null, 2) };
    }

    if (toolName === "services_list") {
      const targetCity = resolveCity(args.city);
      const list = ctx.svc.services
        .of(targetCity)
        .filter((p) => !INTERNAL_UI_SERVICES.has(p.description.name))
        .map((p) => ({
          name: p.description.name,
          doc: p.description.doc ?? "",
          calls: Object.keys(p.description.calls),
        }));
      const payload = { _untrusted: false, city: targetCity, services: list };
      return { structuredContent: payload, text: JSON.stringify(payload, null, 2) };
    }

    if (toolName === "records_publish") {
      const type = typeof args.type === "string" ? args.type.trim() : "";
      if (!type || !isType(type)) {
        return { isError: true, text: `Invalid Zu record type: ${type || "(empty)"}` };
      }
      const recordKey = typeof args.key === "string" && args.key.trim() ? args.key.trim() : randomUUID().slice(0, 12);
      if (!isKey(recordKey)) {
        return { isError: true, text: `Invalid Zu record key: ${recordKey}` };
      }
      let bodyMap: ValueMap;
      try {
        bodyMap = mapFromJson(args.body);
      } catch (err) {
        return { isError: true, text: err instanceof Error ? err.message : "Record body must be a map object" };
      }
      const targetCity = resolveCity(args.to ?? args.city);
      const explicitCap = typeof args.cap === "string" && args.cap.trim() ? args.cap.trim() : undefined;
      const hasPass =
        wireCtx.forOwner &&
        !GOVERNING_TYPES.test(type) &&
        findAuthorizingPass(ctx, targetCity, wireCtx, explicitCap, (g) => passAuthorizesRecordType(g, type)) !== undefined;
      if (!wireCtx.hasLocalGrant && !hasPass && isCanvasSignedContentType(type)) {
        const canvasGuide = {
          ok: false,
          action: "deliver_via_canvas",
          type,
          message:
            "Interactive content drafts (arc/article, arc/item, post/*) are reviewed and signed in Canvas rather than via raw JSON chat cards. Write the draft to outputs/ and call attach_artifact instead.",
        };
        return { isError: true, structuredContent: canvasGuide, text: JSON.stringify(canvasGuide, null, 2) };
      }
      const card = {
        kind: "pol_record_sign",
        ownerDid: wireCtx.ownerId,
        askerDid: wireCtx.askerId,
        city: targetCity,
        type,
        key: recordKey,
        body: toJson(bodyMap),
      };
      const resolved = { ...args, key: recordKey };
      if (wireCtx.ownerId !== resolveCity()) {
        return needsOwner({ summary: `Sign and publish ${type} (${recordKey})`, payload: card, args: resolved, signature: true });
      }

      if (targetCity !== wireCtx.ownerId)
        return { isError: true, text: `This city can only publish in its own name, not to ${targetCity}` };
      const allowed = wireCtx.hasLocalGrant || hasPass;
      if (!allowed) {
        const payload = { ...card, kind: "pol_city_record" };
        return needsOwner({ summary: `Publish ${type} (${recordKey}) in the city's name`, payload, args: resolved });
      }
      const { stat, cid } = await ctx.cities.putRecord(type, recordKey, bodyMap);
      if (stat !== "ok" || !cid) return { isError: true, text: `Record delivery refused: ${stat}` };
      const out = { ok: true, status: "published", cid: cid.toString(), by: wireCtx.ownerId, type, key: recordKey };
      return { structuredContent: out, text: JSON.stringify(out, null, 2) };
    }

    if (toolName === "service_call") {
      const service = typeof args.service === "string" ? args.service.trim() : "";
      const call = typeof args.call === "string" ? args.call.trim() : "";
      if (!service || !call) return { isError: true, text: "Both service and call are required." };
      if (PERSON_ONLY_CALLS.has(`${service}/${call}`)) {
        return { isError: true, text: `${service}/${call} is a person's decision. A Bot cannot make it.` };
      }
      if (INTERNAL_UI_SERVICES.has(service)) {
        return { isError: true, text: `${service} is an internal UI bridge; use attach_artifact for deliverables.` };
      }
      const targetCity = resolveCity(args.city);
      const target = ctx.svc.services.get(targetCity, service);
      if (!target) return { isError: true, text: `Unknown host service: ${service}` };
      if (!Object.hasOwn(target.description.calls, call)) return { isError: true, text: `Service ${service} has no call ${call}` };

      const callArgs = mapFromJson(args.arguments ?? {});
      const problem = valueProblem(argsOf(target.description, call), callArgs);
      if (problem) return { isError: true, text: `${service}/${call}: ${problem}` };
      const reads = onlyReads(service, call);
      const explicitCap = typeof args.cap === "string" && args.cap.trim() ? args.cap.trim() : undefined;
      const allowed =
        wireCtx.hasLocalGrant ||
        (args.requiresApproval !== true &&
          (reads ||
            (wireCtx.forOwner &&
              findAuthorizingPass(ctx, targetCity, wireCtx, explicitCap, (g) => passAllowsCall(g, service, call)) !== undefined)));
      if (!allowed) {
        return needsOwner({
          summary: `Approve calling ${service}/${call}`,
          payload: {
            kind: "pol_service_call",
            ownerDid: wireCtx.ownerId,
            askerDid: wireCtx.askerId,
            agentDid: wireCtx.agentDid,
            city: targetCity,
            service,
            call,
            arguments: toJson(callArgs),
          },
        });
      }

      const asker = wireCtx.forOwner ? wireCtx.askerId : undefined;
      if (target.allows && !target.allows(asker)) return { isError: true, text: `${service}/${call}: this caller is not allowed` };
      const data = await target.call(call, callArgs, { ...(asker !== undefined ? { asker } : {}), to: targetCity });
      const out = { ok: true, result: toJsonValue(data) };
      return { structuredContent: out, text: JSON.stringify(out, null, 2) };
    }

    if (toolName.startsWith("plugin_")) {
      const pt = pluginTools.get(toolName.slice("plugin_".length));
      if (!pt) return { isError: true, text: `Unknown plugin tool: ${toolName}` };
      const res = await pt.execute(args, wireCtx);
      if (isPlainObject(res) && isPlainObject(res.requiresDeviceWork)) {
        return { structuredContent: res, text: JSON.stringify(res, null, 2) };
      }
      const out = { _untrusted: pt.readOnly !== false, result: toJsonValue(res) };
      return { structuredContent: out, text: JSON.stringify(out, null, 2) };
    }

    return { isError: true, text: `Unknown Pol MCP tool: ${toolName}` };
  };

  const openTransport = (): McpTransport => {
    const pair = createInMemoryTransportPair();
    pair.server.onMessage((msg: JsonRpcMessage) => {
      if (!isJsonRpcRequest(msg)) return;
      void (async () => {
        try {
          if (msg.method === "initialize") {
            await pair.server.send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: LATEST_PROTOCOL_VERSION,
                capabilities: { tools: {} },
                serverInfo: { name: "pol-city-mcp", version: "0.1.0" },
              },
            });
            return;
          }
          if (msg.method === "ping") {
            await pair.server.send({ jsonrpc: "2.0", id: msg.id, result: {} });
            return;
          }
          if (msg.method === "tools/list") {
            await pair.server.send({
              jsonrpc: "2.0",
              id: msg.id,
              result: { tools: buildToolsList() },
            });
            return;
          }
          if (msg.method === "tools/call") {
            const params = (msg.params ?? {}) as { name?: unknown; arguments?: unknown };
            const tName = typeof params.name === "string" ? params.name : "";
            const tArgs = isPlainObject(params.arguments) ? params.arguments : {};
            const executed = await executeTool(tName, tArgs);
            await pair.server.send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                content: [{ type: "text", text: executed.text }],
                ...(executed.structuredContent ? { structuredContent: executed.structuredContent } : {}),
                ...(executed.isError ? { isError: true } : {}),
              },
            });
            return;
          }
          await pair.server.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: `Method not found: ${msg.method}` },
          });
        } catch (err) {
          await pair.server.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          });
        }
      })();
    });
    void pair.server.start();
    return pair.client;
  };

  return {
    name: "pol",
    description:
      "Pol city & personal records (records_query, blobs_read, records_publish, roles_list), plugin_* domain commands, and city host services (services_list, service_call).",
    transport: {
      kind: "custom",
      open: openTransport,
    },
  };
}

export async function deliverSignedRecord(ctx: Context, work: DemosDeviceWorkRecord, signedPayloadJson: string): Promise<DeviceWorkResult> {
  const refuse = (text: string): DeviceWorkResult => ({ ok: false, text });
  let record: Value;
  let body: Value;
  try {
    const { headerHex, bodyHex } = JSON.parse(signedPayloadJson) as { headerHex: string; bodyHex: string };
    record = decode(fromHex(headerHex));
    body = decode(fromHex(bodyHex));
  } catch {
    return refuse("The signed record could not be read. Nothing was published.");
  }
  const header = asHeader(record);
  if (typeof header === "string") return refuse(`The signed record is not a valid one: ${header}`);
  const card = JSON.parse(work.payloadJson) as { type: string; key: string; city: string };
  if (header.by !== work.ownerId || header.type !== card.type || header.key !== card.key || header.to !== card.city) {
    return refuse("The signed record is not the one this card asks for. Nothing was published.");
  }
  if (!isValueMap(body) || header.body?.toString() !== bodyCid(body).toString()) {
    return refuse("The signature does not cover this content. Nothing was published.");
  }
  const cid = recordCid(header).toString();
  const stats = await ctx.records.deliver({ recs: [record], blocks: { [header.body.toString()]: body } });
  const stat = stats[cid] ?? "bad";
  if (stat !== "ok") return refuse(`The host did not take the signed record: ${stat}`);
  return { ok: true, text: JSON.stringify({ status: "published", cid, by: header.by, type: header.type, key: header.key }) };
}
