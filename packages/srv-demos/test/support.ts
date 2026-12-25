import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AssistantMessage,
  contentText,
  createModels,
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { isJsonRpcRequest, type JsonRpcMessage, LATEST_PROTOCOL_VERSION, type McpTransport } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import type { PinnedAnswer, requestPinned } from "@pol/public-net";
import { afterEach } from "vitest";
import { type DemosHarnessOptions, DemosServer, type HttpFetchNet, type McpConnectorSpec } from "../src/index.ts";
import { stripSenderEnvelope } from "../src/senders.ts";

export interface Seen {
  readonly system: string;
  readonly last: { readonly role: string; readonly text: string; readonly isError: boolean };
  readonly all: readonly string[];
  hang(): Promise<never>;
}

export type Script = (seen: Seen) => AssistantMessage | Promise<AssistantMessage>;

export const say = (text: string): AssistantMessage => fauxAssistantMessage(fauxText(text));

export const failed = (errorMessage: string): AssistantMessage => fauxAssistantMessage("", { stopReason: "error", errorMessage });

export const call = (tool: string, args: Record<string, unknown>): AssistantMessage =>
  fauxAssistantMessage(fauxToolCall(tool, args as never), { stopReason: "toolUse" });

const dirs: string[] = [];
const servers: DemosServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "srv-demos-test-"));
  dirs.push(dir);
  return dir;
}

export async function closeServer(server: DemosServer): Promise<void> {
  servers.splice(servers.indexOf(server), 1);
  await server.close();
}

export function scripted(script: Script): Pick<DemosHarnessOptions, "models" | "defaultModel"> {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const answer: FauxResponseFactory = async (context, options) => {
    faux.appendResponses([answer]);
    const texts = context.messages.map((message) => ({
      role: message.role,
      text: [
        typeof message.content === "string" ? message.content : contentText(message.content),
        ...(message.role === "system" ? Object.values(message.sections ?? {}) : []),
      ].join("\n"),
      isError: message.role === "toolResult" && message.isError,
    }));
    const said = texts.filter((message) => message.role !== "system");
    return await script({
      system: texts.flatMap((message) => (message.role === "system" ? [message.text] : [])).join("\n"),
      last: said.at(-1) ?? { role: "none", text: "", isError: false },
      all: said.map((message) => message.text),
      hang: () =>
        new Promise((_resolve, reject) => {
          const end = () => reject(new Error("aborted"));
          if (options?.signal?.aborted) end();
          else options?.signal?.addEventListener("abort", end);
        }),
    });
  };
  faux.setResponses([answer]);
  const model = faux.getModel();
  return { models, defaultModel: { provider: model.provider, modelId: model.id } };
}

export async function openServer(script: Script, options: Partial<DemosHarnessOptions> = {}): Promise<DemosServer> {
  const server = await DemosServer.open({ dataDir: makeDataDir(), ...scripted(script), ...options });
  servers.push(server);
  return server;
}

export async function until<T>(what: string, check: () => T | undefined | false | Promise<T | undefined | false>, ms = 3_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

export async function shownTexts(server: DemosServer, threadId: string): Promise<string[]> {
  const { messages } = await server.threads.get({ threadId });
  return messages.flatMap((message) => message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])));
}

interface Sent {
  readonly url: string;
  readonly address: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
}

export function fakeNet(
  answers: Readonly<Record<string, Partial<PinnedAnswer> & { text?: string }>>,
  names: Readonly<Record<string, string>> = {},
) {
  const sent: Sent[] = [];
  const request: typeof requestPinned = async (url, address, opts) => {
    sent.push({ url: url.toString(), address: address.address, method: opts.method ?? "GET", headers: opts.headers });
    const { text = "", ...answer } = answers[url.toString()] ?? { status: 404 };
    return { status: 200, type: "text/plain", bytes: new TextEncoder().encode(text), ...answer };
  };
  const net: HttpFetchNet = { lookup: async (host) => [{ address: names[host] ?? "1.1.1.1", family: 4 }], request };
  return { net, sent };
}

export const obey: Script = (seen) => {
  if (seen.last.role === "toolResult") return say(`${seen.last.isError ? "refused" : "done"}: ${seen.last.text}`);
  if (seen.last.text.includes('kind="approval"')) return say(`Heard: ${seen.last.text.split("\n").slice(1).join(" ")}`);
  const [tool, args] = JSON.parse(stripSenderEnvelope(seen.last.text)) as [string, Record<string, unknown>];
  return call(tool, args);
};

export async function tell(
  server: DemosServer,
  who: string,
  threadId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<string> {
  const { thread } = await server.threads.get({ threadId, limit: 1 });
  await server.threads.send({ ownerId: thread.ownerId, askerId: who, botId: thread.botId, threadId, text: JSON.stringify([tool, args]) });
  await server.waitForThreadIdle(threadId);
  return (await shownTexts(server, threadId)).at(-1) ?? "";
}

const CONNECTOR_TOOLS = [
  { name: "read_items", description: "Read items", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "publish_item", description: "Write an item", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
];

export function fakeConnector(
  answer: (tool: string, args: Record<string, unknown>) => Record<string, unknown>,
  spec: Partial<McpConnectorSpec> = { requireGrantForWrites: true },
): McpConnectorSpec {
  const resultOf = (method: string, params: unknown) => {
    if (method === "initialize") {
      const serverInfo = { name: "ext", version: "1.0.0" };
      return { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo };
    }
    if (method === "tools/list") return { tools: CONNECTOR_TOOLS };
    const { name, arguments: args = {} } = params as { name: string; arguments?: Record<string, unknown> };
    const structuredContent = answer(name, args);
    return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent };
  };
  const open = (): McpTransport => {
    const { server, client } = createInMemoryTransportPair();
    server.onMessage((message: JsonRpcMessage) => {
      if (isJsonRpcRequest(message)) {
        void server.send({ jsonrpc: "2.0", id: message.id, result: resultOf(message.method, message.params) as never });
      }
    });
    void server.start();
    return client;
  };
  return { name: "ext", description: "External test connector", transport: { kind: "custom", open }, ...spec };
}
