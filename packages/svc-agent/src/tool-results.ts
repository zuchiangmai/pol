import { asArray, asObject } from "@pol/svc-kit";

export const ARCHIVE_READ = /^\s*pol\s+archive\s+(index|list|search|readRange)\b[^;|&$\x60<>\n]*$/;
export const ARCHIVE_MCP_READ = /^mcp__pol__archive_(index|list|search|readRange)$/;
export const TOOL_PREVIEW_BYTES = 16 * 1024;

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
