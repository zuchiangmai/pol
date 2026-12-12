import { ARCHIVE_MCP_READ, ARCHIVE_READ, TOOL_PREVIEW_BYTES } from "./tool-results.ts";

export const PI_OUTPUT_FILTER = String.raw`
import { createInterface } from "node:readline";

const archive = new Set();
const read = ${ARCHIVE_READ};
const mcpRead = ${ARCHIVE_MCP_READ};
function evidence(event) {
  const content = event.result?.content;
  const text = Array.isArray(content) && content.length === 1 ? content[0]?.text : content;
  if (typeof text !== "string" || Buffer.byteLength(text) > 2_000_000) return;
  let value;
  try { value = JSON.parse(text); } catch { return; }
  if (value?.ok !== true || !value.data) return;
  const {ok,sync,truncated,data} = value;
  const {ref,version,count,snapshot,hasMore,nextCursor,syncing} = data;
  const rows = data.items ?? data.blocks;
  const items = Array.isArray(rows) ? rows.map(row => ({
    ref:row?.ref,title:row?.title,pending:row?.pending,state:row?.state
  })) : undefined;
  const output = JSON.stringify({ok,sync,truncated,data:{ref,version,count,snapshot,hasMore,nextCursor,syncing,truncated:data.truncated,items}});
  const {type,toolName,toolCallId,isError} = event;
  return JSON.stringify({type,toolName,toolCallId,isError,result:{content:output}});
}

let last;
let ended = false;
const finals = new Map();
let remaining = 128000;
for await (let line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let event;
  try { event = JSON.parse(line); } catch { continue; }
  if (event?.type === "agent_start" || event?.type === "turn_start" || (event?.type === "message_end" && event.message?.role === "assistant")) {
    finals.clear();
    ended = false;
    last = event.type === "message_end" ? event.message : undefined;
  }
  if (event?.type === "agent_end" && Array.isArray(event.messages)) {
    ended = event.willRetry !== true;
    last = ended ? event.messages.findLast(m => m?.role === "assistant") ?? last : undefined;
  }
  if (event?.type === "agent_settled") {
    if (event.aborted) last = {role:"assistant",stopReason:"aborted"};
    if (ended && last?.stopReason === "toolUse" && Array.isArray(last.content)) {
      const calls = last.content.filter(c => c?.type === "toolCall");
      if (calls.length && calls.every(c => finals.get(c.id)?.name === c.name)) {
        last = {role:"assistant",stopReason:"stop",content:calls.map(c => finals.get(c.id).text).join("\n")};
      }
    }
  }
  if ((event?.type === "tool_execution_start" || event?.type === "tool_execution_end") &&
      typeof event.toolName === "string" && !event.toolName.startsWith("pol_")) {
    let max = 8192;
    if (event.type === "tool_execution_end" && event.result?.terminate === true && event.isError === false && typeof event.toolCallId === "string") {
      const {details,content} = event.result;
      const text = event.toolName === "structured_output" && details && typeof details === "object"
        ? JSON.stringify(details)
        : Array.isArray(content) ? content.filter(c => c?.type === "text").map(c => c.text).join("\n") : content;
      if (typeof text === "string" && text.trim() && Buffer.byteLength(text) <= 128000) finals.set(event.toolCallId,{name:event.toolName,text});
    }
    const mcp = mcpRead.test(event.toolName);
    if ((event.toolName === "bash" || mcp) && typeof event.toolCallId === "string") {
      if (event.type === "tool_execution_start" && (mcp || read.test(event.args?.command))) {
        archive.add(event.toolCallId);
        max = 32768;
      }
      if (event.type === "tool_execution_end" && archive.delete(event.toolCallId) && !event.isError) {
        const compact = evidence(event);
        if (compact) {
          line = compact;
          max = 32768;
        }
      }
    }
    if (event.type === "tool_execution_end" && (event.toolName.startsWith("mcp__pol__") || event.toolName==="codemode") && max===8192) {
      const {type,toolName,toolCallId,isError} = event;
      line = JSON.stringify({type,toolName,toolCallId,isError,result:{content:isError?"Tool failed":"Result retained in Pi"}});
    }
    if (Buffer.byteLength(line) > max) {
      const { type, toolName, toolCallId, isError } = event;
      const summary = "[large tool trace omitted]";
      line = JSON.stringify({ type, toolName, toolCallId, isError, args: { summary }, result: { content: summary } });
    }
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes <= remaining) {
      remaining -= bytes;
      process.stdout.write(line + "\n");
    }
  }
}
if (last) {
  const { role, stopReason, errorMessage } = last;
  const content = Array.isArray(last.content)
    ? last.content.filter(c => c?.type === "text" || typeof c === "string")
    : last.content;
  console.log(JSON.stringify({ type: "message_end", message: { role, stopReason, errorMessage, content } }));
}
`;

export const PI_TOOL_PREVIEW = `
  pi.on?.("tool_result", async (event, ctx) => {
    const mcp = ${ARCHIVE_MCP_READ}.exec(event.toolName)?.[1];
    if ((!mcp && event.toolName !== "bash") || event.isError || event.content?.length !== 1 || event.content[0].type !== "text") return;
    const cap = ${TOOL_PREVIEW_BYTES};
    const read = mcp ?? ${ARCHIVE_READ}.exec(event.input?.command)?.[1];
    const legacy = read === "list" || read === "search";
    let raw = event.content[0].text;
    let fullOutputPath = event.details?.fullOutputPath;
    if (!fullOutputPath && !legacy && Buffer.byteLength(raw) <= cap) return;
    const fs = await import("node:fs/promises");
    const result = data => ({content:[{type:"text",text:JSON.stringify(data)}]});
    const hint = "Use jq or a bounded read on fullOutputPath before paging. For discovery repeat the same cursor with a smaller limit. Check sync before claiming a shortfall.";
    const unavailable = () => result({truncated:true,hint:"Output unavailable. Narrow the selection and retry this page."});
    if (fullOutputPath) {
      try {
        if ((await fs.stat(fullOutputPath)).size > 2_000_000) return result({truncated:true,fullOutputPath,hint});
        raw = await fs.readFile(fullOutputPath,"utf8");
      } catch { return unavailable(); }
    }
    let value;
    try { value = JSON.parse(raw); } catch {}
    const data = value?.data;
    const discovery = legacy && (Array.isArray(data?.items) || Array.isArray(data?.blocks));
    if (!discovery && Buffer.byteLength(raw) <= cap) {
      if (!fullOutputPath) return;
      return {content:[{type:"text",text:raw}]};
    }
    if (!fullOutputPath) {
      const {join} = await import("node:path");
      const {randomUUID} = await import("node:crypto");
      const dir = join(ctx.cwd, ".pol", "results");
      try {
        await fs.mkdir(dir,{recursive:true});
        fullOutputPath = join(dir,randomUUID()+".txt");
        await fs.writeFile(fullOutputPath,raw,{flag:"wx",mode:0o600});
      } catch { return unavailable(); }
    }
    const info = {truncated:true,fullOutputPath,hint};
    if (value === undefined) return result({...info,...(!read ? {preview:raw.slice(0,1200)} : {})});
    if (discovery) {
      const entries = rows => Array.isArray(rows) ? rows.map(row => {
        const {id,ref,version,kind,title,by,at,state,pending,private:restricted} = row ?? {};
        return {id,ref,version,kind,title,by,at,state,pending,private:restricted};
      }) : undefined;
      const {count,nextCursor,hasMore,snapshot,syncing,channelId} = data;
      const page = {truncated:true,count,nextCursor,hasMore,snapshot,syncing,channelId,items:entries(data.items),blocks:entries(data.blocks)};
      const output = {ok:value.ok,sync:value.sync,data:page,...info};
      if (Buffer.byteLength(JSON.stringify(output)) <= cap) return result(output);
    }
    if (!read) {
      for (const chars of [180,48]) {
        const preview = JSON.stringify(value,(key,v)=>{
          if (typeof v === "string" && v.length>chars && /^(body|content|text|description|snippet|summary|html|markdown)$/i.test(key)) return v.slice(0,chars)+"…";
          return v;
        });
        const clipped = JSON.parse(preview);
        const output = clipped && typeof clipped==="object" && !Array.isArray(clipped) ? {...clipped,...info} : {preview:clipped,...info};
        if (output.data && typeof output.data === "object" && !Array.isArray(output.data)) output.data.truncated = true;
        if (Buffer.byteLength(JSON.stringify(output)) <= cap) return result(output);
      }
    }
    return result({...info,data:{truncated:true,syncing:data?.syncing === true},sync:{settled:value?.sync?.settled === true}});
  });
`;
