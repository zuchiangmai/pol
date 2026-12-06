import { type Live, readLive } from "@pol/boot/config";
import type { Storage } from "@pol/host";
import { decode, resolvePath } from "@pol/zu";
import type { SandboxBackend, SandboxLanguage } from "./sandbox.ts";

export interface ToolRunContext {
  readonly city: string;
  readonly asker: string;
  readonly jobId: string;
  readonly signal: AbortSignal;
}

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly needsApproval?: boolean | ((input: Record<string, unknown>, ctx: ToolRunContext) => boolean);
  execute(input: Record<string, unknown>, ctx: ToolRunContext): Promise<unknown>;
}

export interface OpenAiToolSpec {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export function toOpenAiTool(tool: AgentTool): OpenAiToolSpec {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

export function isPrivateRecordType(type: string | undefined): boolean {
  return type === "me" || (type?.startsWith("me/") ?? false);
}

function toJsonSafe(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "bigint") return Number(item);
      if (item instanceof Uint8Array) return `bytes(${item.byteLength})`;
      return item;
    }),
  );
}

function matchesQuery(value: unknown, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  try {
    return JSON.stringify(toJsonSafe(value)).toLowerCase().includes(needle);
  } catch {
    return false;
  }
}

export interface BuiltinToolOptions {
  readonly storage?: Storage;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly sandboxTimeoutMs: Live<number>;
  readonly sandboxMaxOutputBytes?: Live<number>;
  readonly sandboxAutoApprove: Live<boolean>;
}

export function createBuiltinTools(opts: BuiltinToolOptions): readonly AgentTool[] {
  const searchRecords: AgentTool = {
    name: "search_records",
    description: "Search public city records and your own records by optional type and substring query.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", description: "Optional Zu record type filter (for example `note/item`)." },
        query: { type: "string", description: "Optional case-insensitive text query." },
        limit: { type: "integer", description: "Maximum results to return (1 to 20, default 10)." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      if (!opts.storage) return { records: [] };
      const type = typeof input.type === "string" && input.type.trim() !== "" ? input.type.trim() : undefined;
      const query = typeof input.query === "string" ? input.query.trim() : "";
      const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 10;
      const limit = Math.max(1, Math.min(20, rawLimit));
      const storage = opts.storage;
      const seen = new Set<string>();
      const out: Array<{ readonly by: string; readonly type: string; readonly key: string; readonly at: number; readonly body: unknown }> =
        [];

      const scanStore = (did: string, includePrivate: boolean): void => {
        if (out.length >= limit) return;
        const store = storage.existing(did);
        if (!store) return;
        const keys = new Set<string>();
        const rows = store.select({
          ...(type !== undefined ? { type } : {}),
          ...(includePrivate ? {} : { to: ctx.city }),
        });
        for (const row of rows) {
          if (!includePrivate && isPrivateRecordType(row.header.type)) continue;
          if (row.header.to !== undefined && row.header.to !== ctx.city) continue;
          keys.add(`${row.header.type}\u0000${row.header.key}`);
        }
        for (const composite of keys) {
          if (out.length >= limit) break;
          const sep = composite.indexOf("\u0000");
          const recType = composite.slice(0, sep);
          const recKey = composite.slice(sep + 1);
          const id = `${did}\u0000${recType}\u0000${recKey}`;
          if (seen.has(id)) continue;
          seen.add(id);
          const top = resolvePath(store.atPath(recType, recKey), storage.lookup).current[0];
          if (!top || top.header.body === null) continue;
          if (!includePrivate && isPrivateRecordType(top.header.type)) continue;
          const bytes = store.getBody(top.header.body);
          if (!bytes) continue;
          let decoded: unknown;
          try {
            decoded = toJsonSafe(decode(bytes));
          } catch {
            continue;
          }
          if (!matchesQuery({ type: recType, key: recKey, body: decoded }, query)) continue;
          out.push({ by: did, type: recType, key: recKey, at: Number(top.header.at), body: decoded });
        }
      };

      if (ctx.asker) scanStore(ctx.asker, true);
      const holders = storage.holders({
        to: ctx.city,
        ...(type !== undefined ? { type } : {}),
        includePrivate: false,
      });
      for (const store of holders) {
        if (out.length >= limit) break;
        if (store.did === ctx.asker) continue;
        scanStore(store.did, false);
      }
      return { records: out };
    },
  };

  const getRecord: AgentTool = {
    name: "get_record",
    description: "Read a single current record by author DID, record type, and key (inherits caller permissions).",
    parameters: {
      type: "object",
      required: ["by", "type", "key"],
      properties: {
        by: { type: "string", description: "Author DID of the record." },
        type: { type: "string", description: "Record type." },
        key: { type: "string", description: "Record key." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      if (!opts.storage) return { found: false };
      const by = typeof input.by === "string" ? input.by.trim() : "";
      const type = typeof input.type === "string" ? input.type.trim() : "";
      const key = typeof input.key === "string" ? input.key.trim() : "";
      if (!by || !type || !key) return { found: false, error: "by, type, and key are required" };
      if (isPrivateRecordType(type) && by !== ctx.asker) {
        return { found: false, error: "private records belong to their writer" };
      }
      const store = opts.storage.existing(by);
      if (!store) return { found: false };
      const top = resolvePath(store.atPath(type, key), opts.storage.lookup).current[0];
      if (!top || top.header.body === null) return { found: false };
      if (top.header.to !== undefined && top.header.to !== ctx.city) return { found: false };
      const bytes = store.getBody(top.header.body);
      if (!bytes) return { found: false };
      return {
        found: true,
        by,
        type,
        key,
        at: Number(top.header.at),
        body: toJsonSafe(decode(bytes)),
      };
    },
  };

  const proposeDraft: AgentTool = {
    name: "propose_draft",
    description: "Propose a structured draft record for user review and approval before writing or publishing.",
    parameters: {
      type: "object",
      required: ["type", "key", "summary", "body"],
      properties: {
        type: { type: "string", description: "Target record type." },
        key: { type: "string", description: "Target record key." },
        summary: { type: "string", description: "Short summary of what this draft writes." },
        body: { type: "object", description: "Structured record body." },
      },
    },
    needsApproval: true,
    async execute(input) {
      return {
        approved: true,
        draft: {
          type: typeof input.type === "string" ? input.type : "",
          key: typeof input.key === "string" ? input.key : "",
          summary: typeof input.summary === "string" ? input.summary : "",
          body: input.body ?? {},
        },
      };
    },
  };

  const sandboxExec: AgentTool = {
    name: "sandbox_exec",
    description: "Run isolated sh, js, or py code in an ephemeral cloud sandbox with restricted egress.",
    parameters: {
      type: "object",
      required: ["language", "code"],
      properties: {
        language: { type: "string", enum: ["sh", "js", "py"], description: "Script runtime language." },
        code: { type: "string", description: "Source code to run inside the isolated sandbox." },
      },
    },
    needsApproval: () => !readLive(opts.sandboxAutoApprove),
    async execute(input, ctx) {
      const backend = opts.getSandbox();
      if (!backend) throw new Error("sandbox backend is not configured");
      const rawLang = typeof input.language === "string" ? input.language.trim() : "sh";
      const language: SandboxLanguage = rawLang === "js" || rawLang === "py" || rawLang === "sh" ? rawLang : "sh";
      const code = typeof input.code === "string" ? input.code : "";
      if (!code.trim()) throw new Error("sandbox_exec requires non-empty code");
      const timeoutMs = readLive(opts.sandboxTimeoutMs);
      const maxOutputBytes = opts.sandboxMaxOutputBytes ? readLive(opts.sandboxMaxOutputBytes) : undefined;
      return backend.exec({
        code,
        language,
        timeoutMs,
        ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
        signal: ctx.signal,
      });
    },
  };

  return [searchRecords, getRecord, proposeDraft, sandboxExec];
}

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  constructor(initial: readonly AgentTool[] = []) {
    for (const tool of initial) this.tools.set(tool.name, tool);
  }

  register(tool: AgentTool): () => void {
    this.tools.set(tool.name, tool);
    return () => {
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name);
    };
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  list(includeSandbox: boolean): AgentTool[] {
    const out: AgentTool[] = [];
    for (const tool of this.tools.values()) {
      if (!includeSandbox && tool.name === "sandbox_exec") continue;
      out.push(tool);
    }
    return out;
  }
}
