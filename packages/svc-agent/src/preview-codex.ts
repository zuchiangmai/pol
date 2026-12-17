import { lstatSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { asArray, asObject, type ModelUsage, SvcFailure } from "@pol/svc-kit";
import type { AgentChatAnswer, AgentChatRequest } from "./pi-models.ts";
import type { AgentJobRow } from "./store.ts";

const model = "gpt-6.3-astra";
export const previewResponseModel = `codex-preview/${model}`;
const unavailable = () => new SvcFailure("busy", "The preview model is unavailable.");
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function usage(value: unknown): ModelUsage | undefined {
  const u = asObject(value);
  if (!u) return undefined;
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = u;
  if (!count(inputTokens) || !count(outputTokens) || !count(cacheReadTokens) || !count(cacheWriteTokens)) throw unavailable();
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    estimated: false,
    ...(count(reasoningTokens) ? { reasoningTokens } : {}),
  };
}

function readAnswer(raw: string): AgentChatAnswer {
  const data = asObject(JSON.parse(raw));
  if (!data || data.model !== model || typeof data.text !== "string" || !count(data.tokens) || typeof data.cut !== "boolean")
    throw unavailable();
  const calls = asArray(data.calls);
  const measured = usage(data.usage);
  return {
    text: data.text,
    model: previewResponseModel,
    cut: data.cut,
    tokens: data.tokens,
    ...(calls ? { calls } : {}),
    ...(measured ? { usage: measured } : {}),
  };
}

async function exchange(socketPath: string, bot: string, req: AgentChatRequest, remaining: number): Promise<AgentChatAnswer> {
  const { slot, messages, tools, think, maxTokens } = req;
  const data = JSON.stringify({ bot, slot, messages, tools, think, maxTokens });
  if (Buffer.byteLength(data) > 24 * 1024 * 1024 || remaining <= 0) throw unavailable();
  const timeout = AbortSignal.timeout(Math.min(remaining, 600_000));
  const signal = req.signal ? AbortSignal.any([timeout, req.signal]) : timeout;
  signal.throwIfAborted();
  return new Promise<AgentChatAnswer>((resolve, reject) => {
    const fail = () => reject(req.signal?.aborted ? req.signal.reason : unavailable());
    const out = request(
      { socketPath, agent: false, path: "/complete", method: "POST", signal, headers: { "Content-Type": "application/json" } },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy();
          fail();
          return;
        }
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          raw += chunk;
          if (raw.length > 4 * 1024 * 1024) {
            res.destroy();
            fail();
          }
        });
        res.on("error", fail);
        res.on("end", () => {
          try {
            resolve(readAnswer(raw));
          } catch {
            fail();
          }
        });
      },
    );
    out.on("error", fail);
    out.end(data);
  });
}

export function isPreviewSite(site: string | undefined) {
  return site === "https://polis.exe.xyz";
}

export function previewCodex(site: string | undefined, directory?: string) {
  if (!isPreviewSite(site) || !process.getuid) return undefined;
  const uid = process.getuid();
  const dir = directory ?? join(homedir(), ".pol-garden-preview");
  try {
    const root = lstatSync(dir);
    if (!root.isDirectory() || root.uid !== uid || (root.mode & 0o077) !== 0) return undefined;
    const path = join(dir, "scope.json");
    const file = lstatSync(path);
    if (!file.isFile() || file.uid !== uid || file.size > 4096) return undefined;
    const socketPath = join(dir, "model.sock");
    const socket = lstatSync(socketPath);
    if (!socket.isSocket() || socket.uid !== uid) return undefined;
    const { owner, expires, bots } = asObject(JSON.parse(readFileSync(path, "utf8"))) ?? {};
    if (typeof owner !== "string" || !owner || !count(expires) || expires <= Date.now() || expires - Date.now() > 4 * 3600_000)
      return undefined;
    const list = asArray(bots);
    if (!list?.length || list.length > 3 || !list.every((id) => typeof id === "string" && id.startsWith("self-"))) return undefined;
    return {
      owner,
      model,
      provider: "Codex",
      bots: list,
      socket: socket.ino,
      async complete(bot: string, req: AgentChatRequest) {
        if (!list.includes(bot) || !["assistant", "vision", "main", "fast"].includes(req.slot)) throw unavailable();
        return exchange(socketPath, bot, req, expires - Date.now());
      },
    };
  } catch {
    return undefined;
  }
}

type PersonalTurn = Pick<AgentJobRow, "asker" | "owner" | "payer" | "bot" | "role" | "profile" | "holder" | "cap" | "plugins" | "uses"> & {
  queuedRoutine?: boolean;
};
export function previewGardenBot(link: NonNullable<ReturnType<typeof previewCodex>>, job: PersonalTurn) {
  if (!job.bot || !link.bots.includes(job.bot) || job.owner !== link.owner || job.asker !== link.owner || job.payer !== link.owner)
    return undefined;
  if (job.holder || job.cap || job.queuedRoutine || job.role !== "general" || job.profile !== "assistant") return undefined;
  return job.plugins?.includes("garden") && job.uses && !job.uses.includes("web") ? job.bot : undefined;
}
