import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  isJsonRpcRequest,
  type JsonRpcMessage,
  LATEST_PROTOCOL_VERSION,
  type Tool as McpTool,
  type McpTransport,
} from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import type { PersonStore, Storage } from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/records";
import type { DemosDeviceWorkRecord, McpConnectorSpec } from "@pol/srv-demos";
import { isWho, operatedCity, verifyStoredPass } from "@pol/svc-kit";
import {
  bodyCid,
  CAP_GRANT_TYPE,
  Cid,
  DRISL,
  decode,
  decodeHeader,
  fromHex,
  type Header,
  isAcceptedDid,
  isHeldBack,
  isKey,
  isType,
  type PassGrant,
  passAllowsCall,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  signRecord,
  type Value,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";

export const SITE_GRANT_TYPE = "site/grant";
export const SITE_REVOKE_TYPE = "site/revoke";

export interface DemosWireContext {
  readonly ownerId: string;
  readonly askerId: string;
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

const READ_ONLY_CALL_NAMES = new Set([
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

function isReadOnlyServiceCall(call: string): boolean {
  const normalized = call.trim().toLowerCase();
  if (READ_ONLY_CALL_NAMES.has(normalized)) return true;
  return (
    normalized.endsWith("-list") ||
    normalized.endsWith("-read") ||
    normalized.endsWith("-view") ||
    normalized.endsWith("-get") ||
    normalized.endsWith("-state") ||
    normalized.endsWith("-status")
  );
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

function toDrislValue(value: unknown): Value {
  if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite number in DRISL value");
    return value;
  }
  if (value instanceof Uint8Array) return value;
  if (Cid.isCid(value)) return value;
  if (Array.isArray(value)) return value.map((item) => toDrislValue(item));
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && typeof value.$link === "string") {
      try {
        return Cid.parse(value.$link);
      } catch {}
    }
    const out: ValueMap = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toDrislValue(v);
    }
    return out;
  }
  throw new Error(`Unsupported value type: ${typeof value}`);
}

export function toDrislMap(value: unknown): ValueMap {
  if (!isPlainObject(value)) throw new Error("Expected a map object");
  const out: ValueMap = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = toDrislValue(v);
  }
  return out;
}

function normalizeExpiryMs(body: ValueMap | undefined): bigint | undefined {
  if (!body) return undefined;
  const raw = body.exp !== undefined ? body.exp : body.end;
  if (typeof raw === "bigint") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return BigInt(Math.trunc(raw));
  return undefined;
}

function extractGrantAgentDid(header: Header, body: ValueMap | undefined): string {
  if (typeof body?.agent === "string" && body.agent.trim()) return body.agent.trim();
  if (typeof body?.who === "string" && body.who.trim()) return body.who.trim();
  return header.key;
}

export function hasActiveSiteGrant(storage: Storage, ownerDid: string, agentDid: string): boolean {
  const owner = ownerDid.trim();
  const agent = agentDid.trim();
  if (!owner || !agent) return false;
  const nowInt = Math.trunc(storage.now());
  storage.releaseHeldBack(nowInt);
  const store = storage.existing(owner);
  if (!store) return false;

  let latestGrantAt: bigint | undefined;
  const paths = store.paths();
  for (const p of paths) {
    if (p.type !== SITE_GRANT_TYPE) continue;
    const held = store.current(SITE_GRANT_TYPE, p.key);
    if (!held || held.header.body === null || isHeldBack(held.header.at, nowInt)) continue;
    const body = readBodyMap(storage, store, held.header);
    if (extractGrantAgentDid(held.header, body) !== agent) continue;
    if (body?.revoked === true || body?.active === false) continue;
    const exp = normalizeExpiryMs(body);
    if (exp !== undefined && exp <= BigInt(nowInt)) continue;
    const at = BigInt(held.header.at);
    if (latestGrantAt === undefined || at > latestGrantAt) latestGrantAt = at;
  }
  if (latestGrantAt === undefined) return false;

  for (const p of paths) {
    if (p.type !== SITE_REVOKE_TYPE) continue;
    const held = store.current(SITE_REVOKE_TYPE, p.key);
    if (!held || held.header.body === null || isHeldBack(held.header.at, nowInt)) continue;
    const body = readBodyMap(storage, store, held.header);
    if (extractGrantAgentDid(held.header, body) !== agent) continue;
    if (BigInt(held.header.at) >= latestGrantAt) return false;
  }
  return true;
}

function passAuthorizesRecordType(grant: PassGrant, recordType: string): boolean {
  const slash = recordType.indexOf("/");
  if (slash > 0 && recordType.indexOf("/", slash + 1) === -1) {
    const prefix = recordType.slice(0, slash);
    const suffix = recordType.slice(slash + 1);
    if (passAllowsCall(grant, prefix, suffix)) return true;
  }
  return passAllowsCall(grant, "records", "publish") || passAllowsCall(grant, "city", "records-publish");
}

function findAuthorizingPass(
  ctx: Context,
  storage: Storage,
  city: string,
  ownerDid: string,
  askerDid: string,
  agentDid: string,
  explicitCapRaw: string | undefined,
  predicate: (grant: PassGrant) => boolean,
): PassGrant | undefined {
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

function extractWireContext(
  rawArgs: Record<string, unknown>,
  defaultCity: string,
): {
  args: Record<string, unknown>;
  wireCtx: DemosWireContext;
} {
  const { _demosContext, ...cleanArgs } = rawArgs;
  const wc = isPlainObject(_demosContext) ? _demosContext : {};
  const ownerId = typeof wc.ownerId === "string" && wc.ownerId ? wc.ownerId : defaultCity;
  return {
    args: cleanArgs,
    wireCtx: {
      ownerId,
      askerId: typeof wc.askerId === "string" && wc.askerId ? wc.askerId : ownerId,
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
  signWithAgentSecret: (ownerId: string, botId: string, bytes: Uint8Array) => Promise<Uint8Array>;
  resolveWorkspaceDir?: (ownerId: string, botId: string) => string;
}): McpConnectorSpec {
  const { ctx, serviceName, pluginTools, signWithAgentSecret, resolveWorkspaceDir } = opts;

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
          "Publish a signed city or personal Zu record ({ type, key?, body }), signing offline with agentDid when granted or creating a DeviceWork sign-off card otherwise.",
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
          "Invoke any Pol city host service (e.g. stt, venue, social, art, workflow), verifying cap/grant or requesting DeviceWork approval when needed.",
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

  const executeTool = async (
    toolName: string,
    rawArgs: Record<string, unknown>,
  ): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown>; text: string }> => {
    let defaultCity = "";
    try {
      defaultCity = resolveCity();
    } catch {}
    const { args, wireCtx } = extractWireContext(rawArgs, defaultCity);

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
          if (isPrivateRecordType(p.type) && store.did !== wireCtx.ownerId && store.did !== wireCtx.askerId) continue;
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
          if (!resolveWorkspaceDir) {
            return { isError: true, text: "Workspace staging is unavailable on this connector." };
          }
          const cleanRel = stageRaw
            .replace(/^\/workspace\/bots\/[^/]+\/+/, "")
            .replace(/^\/workspace\/+/, "")
            .replace(/^(?:\.\/)+/, "");
          if (!cleanRel || isAbsolute(cleanRel) || cleanRel.split("/").includes("..")) {
            return { isError: true, text: `Invalid stageToPath: ${stageRaw}` };
          }
          const wsRoot = realpathSync(resolveWorkspaceDir(wireCtx.ownerId, wireCtx.botId));
          const dest = resolve(wsRoot, cleanRel);
          if (dest !== wsRoot && !dest.startsWith(`${wsRoot}/`)) {
            return { isError: true, text: `stageToPath escapes workspace: ${stageRaw}` };
          }
          const fullBuf = Buffer.alloc(opened.size);
          let copied = 0;
          while (copied < opened.size) {
            const r = await opened.file.read(fullBuf, copied, opened.size - copied, copied);
            if (r.bytesRead === 0) break;
            copied += r.bytesRead;
          }
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, fullBuf.subarray(0, copied));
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
      const list = ctx.svc.services.of(targetCity).map((p) => ({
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
        bodyMap = toDrislMap(args.body);
      } catch (err) {
        return { isError: true, text: err instanceof Error ? err.message : "Record body must be a map object" };
      }
      const targetCity = resolveCity(args.to ?? args.city);
      const storage = ctx.records.storage;
      const isGrantType = type === SITE_GRANT_TYPE || type === SITE_REVOKE_TYPE || type === CAP_GRANT_TYPE;
      const isPersonalSiteOrArc = !isGrantType && (type.startsWith("site/") || type.startsWith("arc/"));

      const siteAuthorized =
        isPersonalSiteOrArc && (hasActiveSiteGrant(storage, wireCtx.ownerId, wireCtx.agentDid) || wireCtx.hasLocalGrant);
      const explicitCap = typeof args.cap === "string" && args.cap.trim() ? args.cap.trim() : undefined;
      const passAuthorized =
        !isGrantType &&
        findAuthorizingPass(ctx, storage, targetCity, wireCtx.ownerId, wireCtx.askerId, wireCtx.agentDid, explicitCap, (g) =>
          passAuthorizesRecordType(g, type),
        ) !== undefined;

      if (!siteAuthorized && !passAuthorized) {
        const reqPayload = {
          requiresDeviceWork: {
            summary: `Sign and publish ${type} (${recordKey}) or grant ${wireCtx.agentDid} automatic publishing`,
            payload: {
              kind: "pol_record_sign",
              ownerDid: wireCtx.ownerId,
              agentDid: wireCtx.agentDid,
              city: targetCity,
              type,
              key: recordKey,
              body: toJsonValue(bodyMap),
              grantOption: {
                type: SITE_GRANT_TYPE,
                key: wireCtx.agentDid,
                body: { agent: wireCtx.agentDid },
              },
            },
          },
        };
        return { structuredContent: reqPayload, text: JSON.stringify(reqPayload, null, 2) };
      }

      const fullBody: ValueMap = {
        ...bodyMap,
        delegator: wireCtx.ownerId,
        via: {
          agent: wireCtx.agentDid,
          bot: wireCtx.botId,
        },
      };
      const published = await publishHostDelegatedRecord({
        ctx,
        targetCity,
        type,
        recordKey,
        fullBody,
        ownerId: wireCtx.ownerId,
        botId: wireCtx.botId,
        signWithAgentSecret,
      });
      if (!published.ok) {
        return { isError: true, text: `Record delivery refused: ${published.stat}` };
      }
      const out = {
        status: "signed_by_city_host",
        cid: published.cid,
        by: targetCity,
        delegator: wireCtx.ownerId,
        agentDid: wireCtx.agentDid,
        type,
        key: recordKey,
      };
      return { structuredContent: out, text: JSON.stringify(out, null, 2) };
    }

    if (toolName === "service_call") {
      const service = typeof args.service === "string" ? args.service.trim() : "";
      const call = typeof args.call === "string" ? args.call.trim() : "";
      if (!service || !call) return { isError: true, text: "Both service and call are required." };
      const targetCity = resolveCity(args.city);
      const target = ctx.svc.services.get(targetCity, service);
      if (!target) return { isError: true, text: `Unknown host service: ${service}` };

      const rawCallArgs = isPlainObject(args.arguments) ? args.arguments : {};
      const callArgs = toDrislMap(rawCallArgs);
      const requiresApproval = !isReadOnlyServiceCall(call) || args.requiresApproval === true;

      if (requiresApproval) {
        const explicitCap = typeof args.cap === "string" && args.cap.trim() ? args.cap.trim() : undefined;
        const granted =
          wireCtx.hasLocalGrant ||
          findAuthorizingPass(ctx, ctx.records.storage, targetCity, wireCtx.ownerId, wireCtx.askerId, wireCtx.agentDid, explicitCap, (g) =>
            passAllowsCall(g, service, call),
          ) !== undefined;
        if (!granted) {
          const reqPayload = {
            requiresDeviceWork: {
              summary: `Approve calling ${service}/${call} or grant ${wireCtx.agentDid} a capability pass`,
              payload: {
                kind: "pol_service_call",
                ownerDid: wireCtx.ownerId,
                askerDid: wireCtx.askerId,
                agentDid: wireCtx.agentDid,
                city: targetCity,
                service,
                call,
                arguments: toJsonValue(callArgs),
              },
            },
          };
          return { structuredContent: reqPayload, text: JSON.stringify(reqPayload, null, 2) };
        }
      }

      const data = await target.call(call, callArgs, {
        asker: wireCtx.askerId,
        to: targetCity,
      });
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

type PolJson = null | boolean | number | string | PolJson[] | { [key: string]: PolJson };

const fallbackTestCitySigner = secretKeySigner(randomSecretKey());

async function publishHostDelegatedRecord(opts: {
  ctx: Context;
  targetCity: string;
  type: string;
  recordKey: string;
  fullBody: ValueMap;
  ownerId?: string;
  botId?: string;
  signWithAgentSecret?: (ownerId: string, botId: string, bytes: Uint8Array) => Promise<Uint8Array>;
}): Promise<{ ok: true; cid: string; stat: string } | { ok: false; stat: string }> {
  if (typeof opts.ctx.cities.putRecord === "function") {
    const putRes = await opts.ctx.cities.putRecord(opts.type, opts.recordKey, opts.fullBody);
    if (putRes.stat === "ok" && putRes.cid) {
      return { ok: true, cid: putRes.cid.toString(), stat: "ok" };
    }
    return { ok: false, stat: putRes.stat };
  }
  if (!isAcceptedDid(opts.targetCity)) {
    return { ok: false, stat: "bad" };
  }
  const storage = opts.ctx.records.storage;
  const nowMs = Math.trunc(storage.now());
  storage.releaseHeldBack(nowMs);
  const cityStore = storage.existing(opts.targetCity);
  const currentHeld = cityStore?.current(opts.type, opts.recordKey);
  const prev = currentHeld ? [currentHeld.cid] : [];
  const minAt = currentHeld ? Number(BigInt(currentHeld.header.at) + 1n) : 0;
  const at = Math.max(nowMs, minAt);
  const bCid = bodyCid(opts.fullBody);
  const header = await signRecord(
    {
      by: opts.targetCity,
      to: opts.targetCity,
      type: opts.type,
      key: opts.recordKey,
      at,
      ...(prev.length > 0 ? { prev } : {}),
      body: bCid,
    },
    fallbackTestCitySigner,
  );
  const cid = recordCid(header).toString();
  const delivered = await opts.ctx.records.deliver({
    recs: [header],
    blocks: { [bCid.toString()]: opts.fullBody },
  });
  const stat = delivered[cid] ?? "bad";
  return stat === "ok" ? { ok: true, cid, stat: "ok" } : { ok: false, stat };
}

export async function deliverClientSignedEnvelope(
  ctx: Context,
  signedPayloadJson: string,
): Promise<{ delivered: boolean; cid?: string; stat?: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(signedPayloadJson);
  } catch {
    return { delivered: false };
  }
  if (!isPlainObject(parsed)) return { delivered: false };
  if (typeof parsed.headerHex === "string" && isPlainObject(parsed.blocks)) {
    const header = decodeHeader(fromHex(parsed.headerHex));
    if (typeof header === "string") return { delivered: false };
    const blocks: Record<string, ValueMap> = {};
    for (const [k, v] of Object.entries(parsed.blocks)) {
      blocks[k] = toDrislMap(v);
    }
    const cid = recordCid(header).toString();
    const res = await ctx.records.deliver({ recs: [header], blocks });
    const stat = res[cid] ?? "ok";
    return { delivered: stat === "ok", cid, stat };
  }
  return { delivered: false };
}

export async function executeApprovedPolDeviceWork(opts: {
  ctx: Context;
  serviceName: string;
  pluginTools: Map<string, RegisteredPluginTool>;
  item: DemosDeviceWorkRecord;
  approve: boolean;
  signedPayloadJson?: string;
}): Promise<PolJson | undefined> {
  if (!opts.approve) {
    return { ok: false, status: "declined" };
  }
  if (opts.signedPayloadJson?.trim()) {
    const envRes = await deliverClientSignedEnvelope(opts.ctx, opts.signedPayloadJson);
    if (envRes.delivered) {
      return {
        ok: true,
        ...(envRes.cid ? { cid: envRes.cid } : {}),
        ...(envRes.stat ? { stat: envRes.stat } : {}),
      };
    }
  }
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(opts.item.payloadJson);
    if (isPlainObject(parsed)) payload = parsed;
  } catch {
    return undefined;
  }
  const kind = typeof payload.kind === "string" ? payload.kind : "";
  const defaultCity = (() => {
    try {
      return operatedCity(opts.ctx, opts.serviceName);
    } catch {
      return "";
    }
  })();

  if (kind === "pol_record_sign") {
    const type = typeof payload.type === "string" ? payload.type.trim() : "";
    const recordKey = typeof payload.key === "string" ? payload.key.trim() : randomUUID().slice(0, 12);
    const targetCity = typeof payload.city === "string" && payload.city.trim() ? payload.city.trim() : defaultCity;
    const ownerDid = typeof payload.ownerDid === "string" && payload.ownerDid.trim() ? payload.ownerDid.trim() : opts.item.ownerId;
    const agentDid = typeof payload.agentDid === "string" ? payload.agentDid.trim() : "";
    if (!type || !isType(type) || !isKey(recordKey)) {
      return { ok: false, error: "Invalid record type or key." };
    }
    const bodyMap = toDrislMap(isPlainObject(payload.body) ? payload.body : {});
    const fullBody: ValueMap = {
      ...bodyMap,
      delegator: ownerDid,
      via: {
        ...(agentDid ? { agent: agentDid } : {}),
        bot: opts.item.botId,
        approvedWorkId: opts.item.workId,
      },
    };
    const pub = await publishHostDelegatedRecord({
      ctx: opts.ctx,
      targetCity,
      type,
      recordKey,
      fullBody,
    });
    if (!pub.ok) {
      return { ok: false, error: `Record delivery refused: ${pub.stat}` };
    }
    return { ok: true, cid: pub.cid, by: targetCity, delegator: ownerDid, type, key: recordKey };
  }

  if (kind === "pol_service_call") {
    const service = typeof payload.service === "string" ? payload.service.trim() : "";
    const call = typeof payload.call === "string" ? payload.call.trim() : "";
    const targetCity = typeof payload.city === "string" && payload.city.trim() ? payload.city.trim() : defaultCity;
    const askerDid = typeof payload.askerDid === "string" && payload.askerDid.trim() ? payload.askerDid.trim() : opts.item.ownerId;
    const target = opts.ctx.svc.services.get(targetCity, service);
    if (!target) return { ok: false, error: `Unknown host service: ${service}` };
    const callArgs = toDrislMap(isPlainObject(payload.arguments) ? payload.arguments : {});
    const data = await target.call(call, callArgs, {
      asker: askerDid,
      to: targetCity,
    });
    return { ok: true, result: toJsonValue(data) as PolJson };
  }

  if (kind === "pol_plugin_command") {
    const tool = typeof payload.tool === "string" ? payload.tool.trim() : "";
    const ownerDid = typeof payload.ownerDid === "string" && payload.ownerDid.trim() ? payload.ownerDid.trim() : opts.item.ownerId;
    const askerDid = typeof payload.askerDid === "string" && payload.askerDid.trim() ? payload.askerDid.trim() : ownerDid;
    const pt = opts.pluginTools.get(tool);
    if (!pt) return { ok: false, error: `Unknown plugin tool: ${tool}` };
    const rawArgs = isPlainObject(payload.arguments) ? payload.arguments : {};
    const res = await pt.execute(rawArgs, {
      ownerId: ownerDid,
      askerId: askerDid,
      botId: opts.item.botId,
      threadId: opts.item.threadId,
      agentDid: "",
      hasLocalGrant: true,
    });
    return { ok: true, result: toJsonValue(res) as PolJson };
  }

  return undefined;
}
