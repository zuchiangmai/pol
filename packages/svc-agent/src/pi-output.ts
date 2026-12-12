export const PI_OUTPUT_FILTER = String.raw`
import { createInterface } from "node:readline";

let last;
let remaining = 128000;
for await (let line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let event;
  try { event = JSON.parse(line); } catch { continue; }
  if (event?.type === "message_end" && event.message?.role === "assistant") last = event.message;
  if (event?.type === "agent_end" && Array.isArray(event.messages)) {
    last = event.messages.findLast(m => m?.role === "assistant") ?? last;
  }
  if ((event?.type === "tool_execution_start" || event?.type === "tool_execution_end") &&
      typeof event.toolName === "string" && !event.toolName.startsWith("pol_")) {
    if (Buffer.byteLength(line) > 8192) {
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
    if (event.toolName !== "bash" || event.isError || event.content?.length !== 1 || event.content[0].type !== "text") return;
    const cap = 16384;
    let raw = event.content[0].text;
    let fullOutputPath = event.details?.fullOutputPath;
    if (!fullOutputPath && Buffer.byteLength(raw) <= cap) return;
    const fs = await import("node:fs/promises");
    const hint = "Use jq or a bounded read on fullOutputPath for omitted data before paging. Check sync status before inferring an empty result.";
    const result = data => ({content:[{type:"text",text:JSON.stringify(data)}]});
    if (fullOutputPath) {
      try {
        if ((await fs.stat(fullOutputPath)).size > 2_000_000) return result({truncated:true,fullOutputPath,hint});
        raw = await fs.readFile(fullOutputPath,"utf8");
      } catch { return; }
    } else {
      const {join} = await import("node:path");
      const {randomUUID} = await import("node:crypto");
      const dir = join(ctx.cwd, ".pol", "results");
      try {
        await fs.mkdir(dir,{recursive:true});
        fullOutputPath = join(dir,randomUUID()+".txt");
        await fs.writeFile(fullOutputPath,raw,{flag:"wx",mode:0o600});
      } catch { return; }
    }
    const info = {truncated:true,fullOutputPath,hint};
    let value;
    try { value = JSON.parse(raw); } catch {
      return result({...info,preview:raw.slice(0,1200)});
    }
    for (const [items,chars] of [[32,180],[12,96],[4,48]]) {
      const preview = JSON.stringify(value,(key,v)=>{
        if (typeof v === "string" && /(?:id|ref|cursor|cid|version|key|did|url|hash|path|token)$/i.test(key)) return v;
        if (Array.isArray(v)) return v.slice(0,items);
        if (typeof v === "string" && v.length>chars) return v.slice(0,chars)+"…";
        return v;
      });
      const data = JSON.parse(preview);
      const output = data && typeof data==="object" && !Array.isArray(data) ? {...data,...info} : {preview:data,...info};
      if (Buffer.byteLength(JSON.stringify(output)) <= cap) return result(output);
    }
    return result(info);
  });
`;
