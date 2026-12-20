import { timingSafeEqual } from "node:crypto";
import type { AgentImPlatformId } from "@pol/contract/svc/agent";
import { SvcFailure } from "@pol/svc-kit";
import type { ImOutboundCard, ImPlatformAdapter, ImSendResult } from "./im-connector.ts";
import type { AgentImChannelRow } from "./im-store.ts";

export interface TelegramUser {
  readonly id: number;
  readonly is_bot?: boolean;
  readonly first_name: string;
  readonly last_name?: string;
  readonly username?: string;
}

export interface TelegramChat {
  readonly id: number;
  readonly type: "private" | "group" | "supergroup" | "channel";
  readonly title?: string;
}

export interface TelegramMessage {
  readonly message_id: number;
  readonly message_thread_id?: number;
  readonly date?: number;
  readonly chat: TelegramChat;
  readonly from?: TelegramUser;
  readonly text?: string;
  readonly caption?: string;
}

export interface TelegramInlineKeyboardButton {
  readonly text: string;
  readonly callback_data?: string;
  readonly url?: string;
}

export interface TelegramInlineKeyboardMarkup {
  readonly inline_keyboard: readonly (readonly TelegramInlineKeyboardButton[])[];
}

export interface TelegramCallbackQuery {
  readonly id: string;
  readonly from: TelegramUser;
  readonly message?: TelegramMessage;
  readonly data?: string;
}

export interface TelegramManagedBotUpdated {
  readonly user: TelegramUser;
  readonly bot: TelegramUser;
}

export interface TelegramUpdate {
  readonly update_id: number;
  readonly message?: TelegramMessage;
  readonly callback_query?: TelegramCallbackQuery;
  readonly managed_bot?: TelegramManagedBotUpdated;
}

interface TelegramApiParameters {
  readonly retry_after?: number;
  readonly migrate_to_chat_id?: number;
}

interface TelegramApiEnvelope<T> {
  readonly ok: boolean;
  readonly result?: T;
  readonly description?: string;
  readonly error_code?: number;
  readonly parameters?: TelegramApiParameters;
}

export interface TelegramBotClientOptions {
  readonly apiBase?: string;
  readonly fetchImpl?: typeof fetch;
  readonly getCitySite?: () => string | undefined;
  readonly requestTimeoutMs?: number;
  readonly maxRateLimitRetries?: number;
  readonly maxRetryAfterSeconds?: number;
}

const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";
const TELEGRAM_MAX_MESSAGE_CHARS = 4000;
const TELEGRAM_DEFAULT_TIMEOUT_MS = 15_000;
const TELEGRAM_MAX_RATE_LIMIT_RETRIES = 3;
const TELEGRAM_MAX_RETRY_AFTER_SECONDS = 5;
const TELEGRAM_ALLOWED_UPDATES = ["message", "callback_query", "managed_bot"] as const;

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPrivateOrLoopbackHost(rawHost: string): boolean {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "::" || host === "0:0:0:0:0:0:0:1" || host === "0:0:0:0:0:0:0:0") return true;
  if (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
  const ipv4Candidate = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : host;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Candidate);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    const c = Number(ipv4[3]);
    const d = Number(ipv4[4]);
    if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function isPublicHttpsUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:") return undefined;
  if (isPrivateOrLoopbackHost(parsed.hostname)) return undefined;
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

export function redactTelegramSecrets(input: string): string {
  return input.replace(/bot\d{1,20}:[A-Za-z0-9_-]+|\d{1,20}:[A-Za-z0-9_-]{6,}/gi, "bot<redacted>").replace(/[a-f0-9]{64}/gi, "<redacted>");
}

export function verifyTelegramSecret(expected: string, actualHeader: string | undefined): boolean {
  if (!expected || !actualHeader) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actualHeader, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function normalizeTelegramThreadId(chatType: string, messageThreadId: number | undefined): number | undefined {
  if (chatType === "private") return undefined;
  if (messageThreadId === undefined || !Number.isSafeInteger(messageThreadId)) return undefined;
  const truncated = Math.trunc(messageThreadId);
  if (truncated <= 1) return undefined;
  return truncated;
}

export function formatTelegramUserLabel(user: TelegramUser): string {
  const handle = user.username?.trim().replace(/^@+/, "");
  if (handle) return `@${handle}`;
  const full = [user.first_name?.trim(), user.last_name?.trim()].filter(Boolean).join(" ").trim();
  return full || String(user.id);
}

export function chunkTelegramText(text: string, maxChars = TELEGRAM_MAX_MESSAGE_CHARS): readonly string[] {
  const limit = Math.max(64, Math.trunc(maxChars));
  const normalized = text.trim();
  if (!normalized) return [];
  if (normalized.length <= limit) return [normalized];
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < normalized.length) {
    const remaining = normalized.length - cursor;
    if (remaining <= limit) {
      const tail = normalized.slice(cursor).trim();
      if (tail) chunks.push(tail);
      break;
    }
    const window = normalized.slice(cursor, cursor + limit);
    let splitAt = window.lastIndexOf("\n\n");
    if (splitAt < Math.floor(limit * 0.4)) splitAt = window.lastIndexOf("\n");
    if (splitAt < Math.floor(limit * 0.4)) splitAt = window.lastIndexOf(" ");
    if (splitAt <= 0) splitAt = limit;
    const part = normalized.slice(cursor, cursor + splitAt).trim();
    if (part) chunks.push(part);
    cursor += splitAt;
    while (cursor < normalized.length && /\s/.test(normalized[cursor] ?? "")) cursor += 1;
  }
  return chunks;
}

export class TelegramApiError extends Error {
  readonly method: string;
  readonly status: number;
  readonly description: string;
  readonly retryAfterSeconds: number | undefined;
  readonly isMessageNotModified: boolean;

  constructor(method: string, status: number, description: string, retryAfterSeconds?: number) {
    const safeDesc = redactTelegramSecrets(description);
    super(redactTelegramSecrets(`Telegram ${method} failed (${status}): ${safeDesc}`));
    this.name = "TelegramApiError";
    this.method = method;
    this.status = status;
    this.description = safeDesc;
    this.retryAfterSeconds = retryAfterSeconds;
    this.isMessageNotModified = status === 400 && /message is not modified/i.test(safeDesc);
  }
}

function extractApiEnvelope<T>(rawText: string): TelegramApiEnvelope<T> | undefined {
  if (!rawText.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!isRecordObject(parsed) || typeof parsed.ok !== "boolean") return undefined;
    const rawParams = isRecordObject(parsed.parameters) ? parsed.parameters : undefined;
    const retryAfter = rawParams && typeof rawParams.retry_after === "number" ? rawParams.retry_after : undefined;
    const migrateToChatId = rawParams && typeof rawParams.migrate_to_chat_id === "number" ? rawParams.migrate_to_chat_id : undefined;
    const parameters: TelegramApiParameters | undefined =
      retryAfter !== undefined || migrateToChatId !== undefined
        ? {
            ...(retryAfter !== undefined ? { retry_after: retryAfter } : {}),
            ...(migrateToChatId !== undefined ? { migrate_to_chat_id: migrateToChatId } : {}),
          }
        : undefined;
    return {
      ok: parsed.ok,
      ...("result" in parsed ? { result: parsed.result as T } : {}),
      ...(typeof parsed.description === "string" ? { description: parsed.description } : {}),
      ...(typeof parsed.error_code === "number" ? { error_code: parsed.error_code } : {}),
      ...(parameters ? { parameters } : {}),
    };
  } catch {
    return undefined;
  }
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function createTimeoutSignal(timeoutMs: number): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

export class TelegramBotClient {
  private readonly token: string;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetch: boolean;
  private readonly getCitySite?: () => string | undefined;
  private readonly requestTimeoutMs: number;
  private readonly maxRateLimitRetries: number;
  private readonly maxRetryAfterSeconds: number;

  constructor(token: string, options: TelegramBotClientOptions = {}) {
    this.token = token;
    this.apiBase = (options.apiBase ?? DEFAULT_TELEGRAM_API_BASE).replace(/\/+$/, "");
    this.hasCustomFetch = options.fetchImpl !== undefined;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (options.getCitySite) this.getCitySite = options.getCitySite;
    this.requestTimeoutMs = options.requestTimeoutMs ?? TELEGRAM_DEFAULT_TIMEOUT_MS;
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? TELEGRAM_MAX_RATE_LIMIT_RETRIES;
    this.maxRetryAfterSeconds = options.maxRetryAfterSeconds ?? TELEGRAM_MAX_RETRY_AFTER_SECONDS;
  }

  private assertNetworkAllowed(): void {
    if (!this.hasCustomFetch && !isPublicHttpsUrl(this.getCitySite?.())) {
      throw new SvcFailure("busy", "Telegram requires a public HTTPS city URL.");
    }
  }

  private async call<T>(method: string, body: Record<string, unknown>, timeoutMs = this.requestTimeoutMs): Promise<T> {
    this.assertNetworkAllowed();
    for (let attempt = 0; ; attempt++) {
      const handle = createTimeoutSignal(timeoutMs);
      try {
        const res = await this.fetchImpl(`${this.apiBase}/bot${this.token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: handle.signal,
        });
        const rawText = await res.text();
        const json = extractApiEnvelope<T>(rawText);
        if (!res.ok || !json?.ok || json.result === undefined) {
          const desc = json?.description ?? (rawText.trim().slice(0, 160) || "unknown error");
          throw new TelegramApiError(method, res.status, desc, json?.parameters?.retry_after);
        }
        return json.result;
      } catch (err) {
        if (err instanceof TelegramApiError && err.status === 429 && attempt < this.maxRateLimitRetries) {
          const retryAfter = err.retryAfterSeconds;
          if (retryAfter === undefined) {
            await sleepMs(Math.min(2_000, 250 * 2 ** attempt));
            continue;
          }
          if (Number.isFinite(retryAfter) && retryAfter <= this.maxRetryAfterSeconds) {
            await sleepMs(Math.max(0, retryAfter) * 1000);
            continue;
          }
        }
        if (err instanceof TelegramApiError || err instanceof SvcFailure) {
          throw err;
        }
        const safeMsg = redactTelegramSecrets(err instanceof Error ? err.message : String(err));
        const wrapped = new Error(safeMsg);
        if (err instanceof Error && err.name === "AbortError") wrapped.name = "AbortError";
        throw wrapped;
      } finally {
        handle.cleanup();
      }
    }
  }

  async getMe(): Promise<TelegramUser> {
    return this.call<TelegramUser>("getMe", {});
  }

  async setWebhook(params: {
    readonly url: string;
    readonly secretToken: string;
    readonly allowedUpdates?: readonly string[];
  }): Promise<boolean> {
    return this.call<boolean>("setWebhook", {
      url: params.url,
      secret_token: params.secretToken,
      allowed_updates: [...(params.allowedUpdates ?? TELEGRAM_ALLOWED_UPDATES)],
    });
  }

  async deleteWebhook(dropPendingUpdates = false): Promise<boolean> {
    return this.call<boolean>("deleteWebhook", {
      drop_pending_updates: dropPendingUpdates,
    });
  }

  async sendMessage(params: {
    readonly chatId: string | number;
    readonly text: string;
    readonly replyToMessageId?: string | number;
    readonly messageThreadId?: number;
    readonly replyMarkup?: TelegramInlineKeyboardMarkup;
  }): Promise<number> {
    const chunks = chunkTelegramText(params.text);
    if (chunks.length === 0) throw new Error("Cannot send an empty Telegram message.");
    let lastMessageId = 0;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const payload: Record<string, unknown> = {
        chat_id: params.chatId,
        text: chunks[i],
        link_preview_options: { is_disabled: true },
      };
      if (i === 0 && params.replyToMessageId !== undefined) {
        const replyId = Number(params.replyToMessageId);
        if (Number.isSafeInteger(replyId) && replyId > 0) {
          payload.reply_parameters = { message_id: replyId, allow_sending_without_reply: true };
        }
      }
      if (params.messageThreadId !== undefined && params.messageThreadId > 1) {
        payload.message_thread_id = Math.trunc(params.messageThreadId);
      }
      if (isLast && params.replyMarkup !== undefined) {
        payload.reply_markup = params.replyMarkup;
      }
      const sent = await this.call<{ readonly message_id: number }>("sendMessage", payload);
      lastMessageId = sent.message_id;
    }
    return lastMessageId;
  }

  async editMessageText(params: {
    readonly chatId: string | number;
    readonly messageId: string | number;
    readonly text: string;
    readonly replyMarkup?: TelegramInlineKeyboardMarkup;
  }): Promise<void> {
    const cleanText = params.text.trim().slice(0, TELEGRAM_MAX_MESSAGE_CHARS);
    const payload: Record<string, unknown> = {
      chat_id: params.chatId,
      message_id: Number(params.messageId),
      text: cleanText,
      link_preview_options: { is_disabled: true },
      reply_markup: params.replyMarkup ?? { inline_keyboard: [] },
    };
    try {
      await this.call<unknown>("editMessageText", payload);
    } catch (err) {
      if (err instanceof TelegramApiError && err.isMessageNotModified) return;
      throw err;
    }
  }

  async answerCallbackQuery(
    callbackQueryId: string,
    options: { readonly text?: string; readonly showAlert?: boolean } = {},
  ): Promise<void> {
    const payload: Record<string, unknown> = {
      callback_query_id: callbackQueryId,
    };
    if (options.text) payload.text = options.text.slice(0, 200);
    if (options.showAlert === true) payload.show_alert = true;
    await this.call<boolean>("answerCallbackQuery", payload, 8_000);
  }

  async getManagedBotToken(userId: number): Promise<string> {
    const result = await this.call<string | { readonly token?: unknown }>("getManagedBotToken", {
      user_id: Math.trunc(userId),
    });
    if (typeof result === "string" && result.trim()) return result.trim();
    if (isRecordObject(result) && typeof result.token === "string" && result.token.trim()) return result.token.trim();
    throw new Error("Telegram getManagedBotToken returned an empty token.");
  }
}

export function buildTelegramReplyMarkup(card: ImOutboundCard): TelegramInlineKeyboardMarkup | undefined {
  const rows: TelegramInlineKeyboardButton[][] = [];
  if (card.options && card.options.length > 0) {
    if (card.options.length === 2 && card.options.every((opt) => opt.label.length <= 20)) {
      rows.push(
        card.options.map((opt) => ({
          text: opt.label,
          callback_data: opt.callbackData,
        })),
      );
    } else {
      for (const opt of card.options) {
        rows.push([{ text: opt.label, callback_data: opt.callbackData }]);
      }
    }
  }
  if (card.openUrl) {
    rows.push([{ text: card.openUrl.label, url: card.openUrl.url }]);
  }
  return rows.length > 0 ? { inline_keyboard: rows } : undefined;
}

export class TelegramBotAdapter implements ImPlatformAdapter {
  readonly platform: AgentImPlatformId = "telegram";
  private readonly fetchImpl?: typeof fetch;
  private readonly getCitySite?: () => string | undefined;

  constructor(options: { readonly fetchImpl?: typeof fetch; readonly getCitySite?: () => string | undefined } = {}) {
    if (options.fetchImpl) this.fetchImpl = options.fetchImpl;
    if (options.getCitySite) this.getCitySite = options.getCitySite;
  }

  clientFor(token: string): TelegramBotClient {
    return new TelegramBotClient(token, {
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      ...(this.getCitySite ? { getCitySite: this.getCitySite } : {}),
    });
  }

  async sendCard(
    channel: AgentImChannelRow,
    target: { readonly chatId: string; readonly threadId?: number; readonly replyToMessageId?: string },
    card: ImOutboundCard,
  ): Promise<ImSendResult> {
    if (!channel.botToken) {
      throw new SvcFailure("busy", "Telegram bot token is missing.");
    }
    const client = this.clientFor(channel.botToken);
    const replyMarkup = buildTelegramReplyMarkup(card);
    const messageId = await client.sendMessage({
      chatId: target.chatId,
      text: card.text,
      ...(target.replyToMessageId !== undefined ? { replyToMessageId: target.replyToMessageId } : {}),
      ...(target.threadId !== undefined ? { messageThreadId: target.threadId } : {}),
      ...(replyMarkup ? { replyMarkup } : {}),
    });
    return { messageId: String(messageId) };
  }

  async editCard(
    channel: AgentImChannelRow,
    target: { readonly chatId: string; readonly messageId: string; readonly text: string },
  ): Promise<void> {
    if (!channel.botToken) return;
    const client = this.clientFor(channel.botToken);
    await client.editMessageText({
      chatId: target.chatId,
      messageId: target.messageId,
      text: target.text,
      replyMarkup: { inline_keyboard: [] },
    });
  }

  async disconnect(channel: AgentImChannelRow): Promise<void> {
    if (!channel.botToken) return;
    const client = this.clientFor(channel.botToken);
    await client.deleteWebhook(false);
  }
}
