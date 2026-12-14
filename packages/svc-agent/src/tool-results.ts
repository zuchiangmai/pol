import { asArray, asObject } from "@pol/svc-kit";

export const ARCHIVE_READ = /^\s*pol\s+archive\s+(index|list|search|readRange)\b[^;|&$\x60<>\n]*$/;
export const ARCHIVE_MCP_READ = /^mcp__pol__archive_(index|list|search|readRange)$/;
const TOOL_PREVIEW_BYTES = 16 * 1024;

export function searchIndex(value: unknown): unknown {
  const result = asObject(value);
  const records = asArray(result?.records);
  if (!records) return value;
  const metadata = (row: unknown) => {
    const record = asObject(row);
    if (!record) return row;
    const { body, ...fields } = record;
    const info = asObject(body);
    const title = typeof info?.title === "string" ? info.title : undefined;
    const kind = typeof info?.kind === "string" ? info.kind : undefined;
    return { ...fields, title, kind };
  };
  const output = { ...result, records: records.map((row) => (asObject(row)?.type === "arc/item" ? metadata(row) : row)) };
  if (Buffer.byteLength(JSON.stringify(output)) <= TOOL_PREVIEW_BYTES) return output;
  const page = { ...result, records: records.map(metadata) };
  if (Buffer.byteLength(JSON.stringify(page)) <= TOOL_PREVIEW_BYTES) return page;
  return { truncated: true, hint: "Repeat this search with the same cursor and a smaller limit or narrower filters." };
}

export function pageIsIntact(result: Record<string, unknown>): boolean {
  const data = asObject(result.data) ?? result;
  return (
    result.ok !== false &&
    result.truncated !== true &&
    data.truncated !== true &&
    data.syncing !== true &&
    asObject(result.sync)?.settled !== false
  );
}

export function followsArchiveIndex(
  input: Record<string, unknown>,
  result: Record<string, unknown>,
  cursors: Map<string, string>,
): boolean {
  const data = asObject(result.data);
  const rows = asArray(data?.items);
  if (!data || !rows || !pageIsIntact(result) || (data.count !== undefined && rows.length !== data.count)) return false;
  for (const row of rows) {
    const ref = asObject(row)?.ref;
    if (typeof ref !== "string" || !ref.trim()) return false;
  }
  const cursor = /(?:^|\s)--cursor(?:=|\s+)(?:'([^']*)'|"([^"]*)"|(\S+))/.exec(typeof input.command === "string" ? input.command : "");
  const from = typeof input.cursor === "string" ? input.cursor : (cursor?.[1] ?? cursor?.[2] ?? cursor?.[3]);
  const snapshot = typeof data.snapshot === "string" ? data.snapshot : undefined;
  if (from === undefined) {
    if (asObject(result.sync)?.settled !== true) return false;
  } else if (!snapshot || cursors.get(snapshot) !== from) return false;
  if (snapshot && typeof data.nextCursor === "string" && data.hasMore === true) cursors.set(snapshot, data.nextCursor);
  return true;
}

interface CliOutputSpillFs {
  statSize(path: string): Promise<number>;
  readText(path: string): Promise<string>;
  writeSpill(raw: string): Promise<string>;
}

export interface CliToolResultEvent {
  readonly toolName: string;
  readonly input?: { readonly command?: string };
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
  readonly details?: { readonly fullOutputPath?: string };
  readonly isError?: boolean;
}

export async function boundCliToolOutput(
  event: CliToolResultEvent,
  spillFs: CliOutputSpillFs,
): Promise<{ content: { type: "text"; text: string }[] } | undefined> {
  const mcp = ARCHIVE_MCP_READ.exec(event.toolName)?.[1];
  const first = event.content?.[0];
  if (
    (!mcp && event.toolName !== "bash") ||
    event.isError ||
    event.content?.length !== 1 ||
    first?.type !== "text" ||
    typeof first.text !== "string"
  ) {
    return undefined;
  }
  const cap = TOOL_PREVIEW_BYTES;
  const read = mcp ?? ARCHIVE_READ.exec(event.input?.command ?? "")?.[1];
  const legacy = read === "list" || read === "search";
  let raw = first.text;
  let fullOutputPath = event.details?.fullOutputPath;
  if (!fullOutputPath && !legacy && Buffer.byteLength(raw) <= cap) return undefined;

  const result = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
  const hint =
    "Use jq or a bounded read on fullOutputPath before paging. For discovery repeat the same cursor with a smaller limit. Check sync before claiming a shortfall.";
  const unavailable = () => result({ truncated: true, hint: "Output unavailable. Narrow the selection and retry this page." });

  if (fullOutputPath) {
    try {
      if ((await spillFs.statSize(fullOutputPath)) > 2_000_000) return result({ truncated: true, fullOutputPath, hint });
      raw = await spillFs.readText(fullOutputPath);
    } catch {
      return unavailable();
    }
  }

  let value: Record<string, unknown> | undefined;
  try {
    value = asObject(JSON.parse(raw));
  } catch {
    value = undefined;
  }
  const data = asObject(value?.data);
  const discovery = legacy && (Array.isArray(data?.items) || Array.isArray(data?.blocks));
  if (!discovery && Buffer.byteLength(raw) <= cap) {
    if (!fullOutputPath) return undefined;
    return { content: [{ type: "text", text: raw }] };
  }
  if (!fullOutputPath) {
    try {
      fullOutputPath = await spillFs.writeSpill(raw);
    } catch {
      return unavailable();
    }
  }
  const info = { truncated: true, fullOutputPath, hint };
  if (value === undefined) return result({ ...info, ...(!read ? { preview: raw.slice(0, 1200) } : {}) });
  if (discovery && data) {
    const entries = (rows: unknown) =>
      Array.isArray(rows)
        ? rows.map((row) => {
            const obj = asObject(row) ?? {};
            const { id, ref, version, kind, title, by, at, state, pending, private: restricted } = obj;
            return { id, ref, version, kind, title, by, at, state, pending, private: restricted };
          })
        : undefined;
    const { count, nextCursor, hasMore, snapshot, syncing, channelId } = data;
    const page = {
      truncated: true,
      count,
      nextCursor,
      hasMore,
      snapshot,
      syncing,
      channelId,
      items: entries(data.items),
      blocks: entries(data.blocks),
    };
    const output = { ok: value.ok, sync: value.sync, data: page, ...info };
    if (Buffer.byteLength(JSON.stringify(output)) <= cap) return result(output);
  }
  if (!read) {
    for (const chars of [180, 48]) {
      const preview = JSON.stringify(value, (key, v) => {
        if (typeof v === "string" && v.length > chars && /^(body|content|text|description|snippet|summary|html|markdown)$/i.test(key)) {
          return `${v.slice(0, chars)}…`;
        }
        return v;
      });
      const clipped: unknown = JSON.parse(preview);
      const clippedObj = asObject(clipped);
      const output: Record<string, unknown> = clippedObj ? { ...clippedObj, ...info } : { preview: clipped, ...info };
      const outData = asObject(output.data);
      if (outData) output.data = { ...outData, truncated: true };
      if (Buffer.byteLength(JSON.stringify(output)) <= cap) return result(output);
    }
  }
  const syncObj = asObject(value.sync);
  return result({ ...info, data: { truncated: true, syncing: data?.syncing === true }, sync: { settled: syncObj?.settled === true } });
}

export function compactHostToolEventOutput(toolName: string, command: string | undefined, text: string, isError: boolean): string {
  if (isError) {
    return Buffer.byteLength(text) > 8_192 ? "[large tool trace omitted]" : text;
  }
  const isArchiveRead = ARCHIVE_MCP_READ.test(toolName) || (toolName === "bash" && Boolean(command && ARCHIVE_READ.test(command)));
  if (isArchiveRead) {
    if (Buffer.byteLength(text) <= 2_000_000) {
      try {
        const val = asObject(JSON.parse(text));
        const data = asObject(val?.data);
        if (val?.ok === true && data) {
          const { ok, sync, truncated } = val;
          const { ref, version, count, snapshot, hasMore, nextCursor, syncing } = data;
          const rows = data.items ?? data.blocks;
          const items = Array.isArray(rows)
            ? rows.map((row) => {
                const r = asObject(row);
                return { ref: r?.ref, title: r?.title, pending: r?.pending, state: r?.state };
              })
            : undefined;
          const compact = JSON.stringify({
            ok,
            sync,
            truncated,
            data: { ref, version, count, snapshot, hasMore, nextCursor, syncing, truncated: data.truncated, items },
          });
          if (Buffer.byteLength(compact) <= 32_768) return compact;
        }
      } catch {
        return Buffer.byteLength(text) > 8_192 ? "[large tool trace omitted]" : text;
      }
    }
    return Buffer.byteLength(text) > 32_768 ? "[large tool trace omitted]" : text;
  }
  if (toolName === "codemode" || toolName.startsWith("mcp__pol__")) {
    return "Result retained in Pi";
  }
  return Buffer.byteLength(text) > 8_192 ? "[large tool trace omitted]" : text;
}
