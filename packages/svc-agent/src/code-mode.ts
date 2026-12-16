import { type CodemodeResult, CodemodeSandbox, type CodemodeTool, renderToolSignature } from "@earendil-works/pi-codemode";
import { asObject } from "@pol/svc-kit";
import type { ToolCall, ToolDefinition, ToolInvocation, ToolInvokeOptions, ToolPolicyBridge, TurnAuthCtx } from "./modules.ts";
import { MODEL_SUMMARY_CHARS } from "./tools-policy.ts";

const RUN_CODE_TOOL = "run_code";
const CODE_CHARS = 20_000;
const SIGNATURE_CHARS = 600;
const DESCRIPTION_CHARS = 12_000;
const MEMORY_LIMIT_BYTES = 32 * 1024 * 1024;

const CODE_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "object",
  properties: {
    code: {
      type: "string",
      description: "JavaScript run inside a sealed sandbox. Call tools with await tools.<name>(args) and return the answer.",
    },
  },
  required: ["code"],
  additionalProperties: false,
};

interface CodeModeOptions {
  readonly enabled: () => boolean;
  readonly timeoutMs: () => number;
}

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join("")}\n… ${chars.length - max} more characters not shown.`;
}

function show(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

function describe(reads: readonly ToolDefinition[]): string {
  const lines = reads.map((def) => {
    const signature = renderToolSignature({ name: def.name, inputSchema: def.inputSchema }, { inputMaxChars: SIGNATURE_CHARS });
    return `- tools.${signature}\n  ${def.description.split("\n")[0] ?? ""}`;
  });
  return clip(
    [
      "Run a short JavaScript program that joins several read-only tools in one go and returns a compact answer.",
      "Use it when a question needs data from two or more tools, or many calls to one tool. It cannot change anything.",
      "There is no network, file system, process or environment. Long or memory-hungry programs are stopped.",
      "Print with console.log or text(); the value you return is sent back as JSON. Keep the result small.",
      "",
      "Tools:",
      ...lines,
    ].join("\n"),
    DESCRIPTION_CHARS,
  );
}

function summary(result: CodemodeResult): string {
  const printed = result.output.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
  const calls = result.calls.length > 0 ? `Tool calls: ${result.calls.map((call) => `${call.name} ${call.status}`).join(", ")}` : "";
  const value = result.ok ? show(result.value) : "";
  return clip(
    [printed, value ? `Result: ${value}` : "", calls].filter(Boolean).join("\n") || "The program returned nothing.",
    MODEL_SUMMARY_CHARS,
  );
}

export class CodeModeTools implements ToolPolicyBridge {
  private readonly inner: ToolPolicyBridge;
  private readonly opts: CodeModeOptions;

  constructor(inner: ToolPolicyBridge, opts: CodeModeOptions) {
    this.inner = inner;
    this.opts = opts;
  }

  async listAvailableTools(ctx: TurnAuthCtx): Promise<readonly ToolDefinition[]> {
    const base = await this.inner.listAvailableTools(ctx);
    if (!this.opts.enabled()) return base;
    const reads = base.filter((def) => def.effect === "read");
    if (reads.length === 0) return base;
    return [...base, { name: RUN_CODE_TOOL, description: describe(reads), effect: "read", inputSchema: CODE_SCHEMA }];
  }

  async invoke(ctx: TurnAuthCtx, call: ToolCall, opts: ToolInvokeOptions = {}): Promise<ToolInvocation> {
    if (call.name !== RUN_CODE_TOOL) return this.inner.invoke(ctx, call, opts);
    if (!this.opts.enabled()) return { kind: "denied", reason: `There is no tool named ${RUN_CODE_TOOL} that you can use here.` };
    const code = asObject(call.input)?.code;
    if (typeof code !== "string" || !code.trim()) return { kind: "denied", reason: "Give the program as a non-empty code string." };
    if (code.length > CODE_CHARS) return { kind: "denied", reason: `Keep the program under ${CODE_CHARS} characters.` };
    const reads = (await this.inner.listAvailableTools(ctx)).filter((def) => def.effect === "read");
    let seq = 0;
    const tools: CodemodeTool[] = reads.map((def) => ({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
      execute: async (args, { signal }) => {
        seq += 1;
        const out = await this.inner.invoke(ctx, { callId: `${call.callId}:${seq}`, name: def.name, input: args ?? {} }, { signal });
        if (out.kind === "ok") return out.uiPayload ?? out.modelSummary;
        throw new Error(out.kind === "denied" ? out.reason : `${def.name} needs a person's approval and cannot run inside a program.`);
      },
    }));
    const sandbox = new CodemodeSandbox({ tools, timeoutMs: this.opts.timeoutMs(), memoryLimitBytes: MEMORY_LIMIT_BYTES });
    try {
      const result = await sandbox.execute(code, opts.signal ? { signal: opts.signal } : {});
      if (result.ok) return { kind: "ok", uiPayload: { value: result.value, calls: result.calls }, modelSummary: summary(result) };
      const name = result.error.name ? `${result.error.name}: ` : "";
      return {
        kind: "denied",
        reason: clip(`The program stopped (${result.error.kind}). ${name}${result.error.message}\n${summary(result)}`, MODEL_SUMMARY_CHARS),
      };
    } finally {
      await sandbox.close();
    }
  }
}
