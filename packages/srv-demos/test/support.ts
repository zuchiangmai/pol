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
import { afterEach } from "vitest";
import { type DemosHarnessOptions, DemosServer } from "../src/index.ts";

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

export async function openServer(script: Script, options: Partial<DemosHarnessOptions> = {}): Promise<DemosServer> {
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
  const server = await DemosServer.open({
    dataDir: makeDataDir(),
    models,
    defaultModel: { provider: model.provider, modelId: model.id },
    ...options,
  });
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
