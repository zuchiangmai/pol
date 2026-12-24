import { createHash, randomBytes } from "node:crypto";
import type { AgentImChannelStatus, AgentImPlatformId } from "@pol/contract/svc/agent";
import { validTelegramUsername } from "@pol/contract/svc/telegram";
import { asObject, SvcFailure } from "@pol/svc-kit";
import { type AgentImChannelRow, type ImPreferences, type ImReceiptStatus, ImVaultUnavailable } from "./im-store.ts";
import {
  chunkTelegramText,
  formatTelegramUserLabel,
  isPublicHttpsUrl,
  normalizeTelegramThreadId,
  redactTelegramSecrets,
  TelegramApiError,
  TelegramBotAdapter,
  type TelegramCallbackQuery,
  type TelegramManagedBotUpdated,
  type TelegramMessage,
  type TelegramUpdate,
  type TelegramUser,
  verifyTelegramSecret,
} from "./im-telegram.ts";
import { requirePersonalBotOwner, resolveJobOwner } from "./roles.ts";
import type { AgentJobRow, AgentStore, DeliverableItem, OwnerQuestion, PendingApproval } from "./store.ts";

import { personalChat } from "./turn-context.ts";

export const AGENT_IM_MOUNT_PATH = "pol-agent-im/";
export const AGENT_IM_METHODS = ["POST"] as const;

const CLAIM_TTL_MS = 15 * 60_000;
const MAX_WEBHOOK_BODY_BYTES = 1_048_576;
const MAX_APPROVAL_OPTIONS = 8;
const CLAIM_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?\s+claim_([A-Za-z0-9_-]+)$/i;
const CALLBACK_TOKEN_RE = /^pol1:([0-9a-f]{24})$/;
const TELEGRAM_TOKEN_RE = /^\d+:[A-Za-z0-9_-]{6,}$/;

export interface ImOutboundOption {
  readonly label: string;
  readonly callbackData: string;
}

export interface ImOutboundOpenUrl {
  readonly label: string;
  readonly url: string;
}

export interface ImOutboundCard {
  readonly operationId: string;
  readonly text: string;
  readonly options?: readonly ImOutboundOption[];
  readonly openUrl?: ImOutboundOpenUrl;
}

export interface ImSendResult {
  readonly messageId: string;
}

export interface ImDeliveryOutcome {
  readonly status: ImReceiptStatus;
  readonly messageId?: string;
  readonly error?: string;
  readonly skipped?: boolean;
}

interface ImDeliveryTarget {
  readonly chatId: string;
  readonly threadId?: number;
  readonly replyToMessageId?: string;
}

export interface ImPlatformAdapter {
  readonly platform: AgentImPlatformId;
  sendCard(channel: AgentImChannelRow, target: ImDeliveryTarget, card: ImOutboundCard): Promise<ImSendResult>;
  editCard(
    channel: AgentImChannelRow,
    target: { readonly chatId: string; readonly messageId: string; readonly text: string },
  ): Promise<void>;
  disconnect(channel: AgentImChannelRow): Promise<void>;
}

export interface ImPublicChannel extends ImPreferences {
  readonly routedBots: string[];
  readonly platform: AgentImPlatformId;
  readonly bot: string;
  readonly owner: string;
  readonly enabled: boolean;
  readonly status: AgentImChannelStatus;
  readonly botUsername?: string;
  readonly botDisplayName?: string;
  readonly linkedAccountLabel?: string;
  readonly chatTitle?: string;
  readonly claimUrl?: string;
  readonly claimExpiresAt?: number;
  readonly managedCreateUrl?: string;
  readonly lastError?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ApprovalSettledResolution {
  readonly allow: boolean;
  readonly approver: string;
  readonly answer?: string;
  readonly skipped?: boolean;
}

export interface TurnFinishedOutcome {
  readonly state: "done" | "stopped" | "failed";
  readonly text?: string;
  readonly error?: string;
  readonly deliverables?: readonly DeliverableItem[];
}

export interface ImConnectorRunner {
  startChat(
    asker: string,
    input: {
      readonly id?: string;
      readonly bot?: string;
      readonly continueBot?: boolean;
      readonly owner?: string;
      readonly role?: string;
      readonly ask: string;
    },
  ): Promise<{ readonly job: string; readonly state: string }>;
  sayChat(asker: string, jobId: string, text: string): Promise<{ readonly job: string; readonly state: string }>;
  approve(
    asker: string,
    input: {
      readonly job: string;
      readonly callId: string;
      readonly allow: boolean;
      readonly input?: string;
    },
  ): { readonly job: string; readonly state: string };
}

export interface ImConnectorServiceOptions {
  readonly city: string;
  readonly store: AgentStore;
  readonly runner: ImConnectorRunner;
  readonly isCoordinator: (did: string) => boolean;
  readonly canUsePersonal?: (did: string) => boolean;
  readonly getCitySite?: () => string | undefined;
  readonly getTelegramManagerBotUsername?: () => string | undefined;
  readonly getTelegramManagerToken?: () => string | undefined;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

export interface ImConnectInput {
  readonly platform: string;
  readonly bot: string;
  readonly owner?: string;
  readonly token?: string;
  readonly mode?: string;
  readonly botLabel?: string;
  readonly username?: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function normalizeImSubpath(reqUrl: string, rest?: string): string {
  if (rest !== undefined) return rest.replace(/^\/+|\/+$/g, "");
  const pathname = new URL(reqUrl).pathname;
  for (const prefix of ["/.well-known/pol-agent-im/", "/pol-agent-im/"]) {
    if (pathname.startsWith(prefix)) return pathname.slice(prefix.length).replace(/^\/+|\/+$/g, "");
  }
  return pathname.replace(/^\/+|\/+$/g, "");
}

function parseTelegramUser(raw: unknown): TelegramUser | undefined {
  const obj = asObject(raw);
  if (!obj || typeof obj.id !== "number" || !Number.isSafeInteger(obj.id)) return undefined;
  return {
    id: Math.trunc(obj.id),
    ...(typeof obj.is_bot === "boolean" ? { is_bot: obj.is_bot } : {}),
    first_name: typeof obj.first_name === "string" ? obj.first_name : "",
    ...(typeof obj.last_name === "string" ? { last_name: obj.last_name } : {}),
    ...(typeof obj.username === "string" ? { username: obj.username } : {}),
  };
}

function parseTelegramMessage(raw: unknown): TelegramMessage | undefined {
  const obj = asObject(raw);
  if (!obj || typeof obj.message_id !== "number" || !Number.isSafeInteger(obj.message_id)) return undefined;
  const chatObj = asObject(obj.chat);
  if (!chatObj || typeof chatObj.id !== "number" || !Number.isSafeInteger(chatObj.id)) return undefined;
  const chatType =
    chatObj.type === "private" || chatObj.type === "group" || chatObj.type === "supergroup" || chatObj.type === "channel"
      ? chatObj.type
      : undefined;
  if (!chatType) return undefined;
  const from = parseTelegramUser(obj.from);
  return {
    message_id: Math.trunc(obj.message_id),
    ...(typeof obj.message_thread_id === "number" && Number.isSafeInteger(obj.message_thread_id)
      ? { message_thread_id: Math.trunc(obj.message_thread_id) }
      : {}),
    ...(typeof obj.date === "number" ? { date: Math.trunc(obj.date) } : {}),
    chat: {
      id: Math.trunc(chatObj.id),
      type: chatType,
      ...(typeof chatObj.title === "string" ? { title: chatObj.title } : {}),
    },
    ...(from ? { from } : {}),
    ...(typeof obj.text === "string" ? { text: obj.text } : {}),
    ...(typeof obj.caption === "string" ? { caption: obj.caption } : {}),
  };
}

function parseTelegramCallbackQuery(raw: unknown): TelegramCallbackQuery | undefined {
  const obj = asObject(raw);
  if (!obj || typeof obj.id !== "string" || !obj.id) return undefined;
  const from = parseTelegramUser(obj.from);
  if (!from) return undefined;
  const message = parseTelegramMessage(obj.message);
  return {
    id: obj.id,
    from,
    ...(message ? { message } : {}),
    ...(typeof obj.data === "string" ? { data: obj.data } : {}),
  };
}

function parseTelegramManagedBot(raw: unknown): TelegramManagedBotUpdated | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  const user = parseTelegramUser(obj.user);
  const bot = parseTelegramUser(obj.bot);
  if (!user || !bot) return undefined;
  return { user, bot };
}

function parseTelegramUpdate(raw: Record<string, unknown>): TelegramUpdate | undefined {
  if (typeof raw.update_id !== "number" || !Number.isSafeInteger(raw.update_id)) return undefined;
  const message = parseTelegramMessage(raw.message);
  const callbackQuery = parseTelegramCallbackQuery(raw.callback_query);
  const managedBot = parseTelegramManagedBot(raw.managed_bot);
  return {
    update_id: Math.trunc(raw.update_id),
    ...(message ? { message } : {}),
    ...(callbackQuery ? { callback_query: callbackQuery } : {}),
    ...(managedBot ? { managed_bot: managedBot } : {}),
  };
}

function makeManagedBotUsername(botId: string): string {
  const slug = botId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 14);
  const prefix = slug || "bot";
  const suffix = randomBytes(3).toString("hex");
  return `pol_${prefix}_${suffix}_bot`.slice(0, 32);
}

function buildManagedCreateUrl(managerUsername: string, suggestedUsername: string, label: string): string {
  const cleanManager = managerUsername.trim().replace(/^@+/, "");
  const cleanSuggested = suggestedUsername.trim().replace(/^@+/, "");
  const cleanLabel = label.trim() || "Pol Assistant";
  return `https://t.me/newbot/${encodeURIComponent(cleanManager)}/${encodeURIComponent(cleanSuggested)}?name=${encodeURIComponent(cleanLabel)}`;
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function formatApprovalPrompt(pending: PendingApproval): string {
  const args = parseJsonObjectSafe(pending.input);
  if (pending.tool === "publish_city_notice") {
    const title = typeof args?.title === "string" && args.title.trim() ? args.title.trim() : undefined;
    const text = typeof args?.text === "string" && args.text.trim() ? args.text.trim().slice(0, 1200) : "";
    return ["Publish city notice", ...(title ? [`Title: ${title}`] : []), ...(text ? [text] : [])].join("\n\n");
  }
  if (pending.tool === "publish_city_archive") {
    const title = typeof args?.title === "string" && args.title.trim() ? args.title.trim() : undefined;
    const summary =
      (typeof args?.about === "string" && args.about.trim()) ||
      (typeof args?.desc === "string" && args.desc.trim()) ||
      (typeof args?.text === "string" && args.text.trim().slice(0, 800)) ||
      "";
    return ["Publish archive item", ...(title ? [`Title: ${title}`] : []), ...(summary ? [summary] : [])].join("\n\n");
  }
  if (pending.tool === "routine_save") {
    const name = typeof args?.name === "string" && args.name.trim() ? args.name.trim() : undefined;
    const trigger =
      (typeof args?.schedule === "string" && args.schedule.trim()) ||
      (typeof args?.eventType === "string" && args.eventType.trim()) ||
      undefined;
    return ["Save routine", ...(name ? [name] : []), ...(trigger ? [`Trigger: ${trigger}`] : [])].join("\n");
  }
  if (pending.tool === "personal_memory") {
    const action = typeof args?.action === "string" && args.action.trim() ? args.action.trim() : "update";
    const topic = typeof args?.topic === "string" && args.topic.trim() ? args.topic.trim() : undefined;
    return topic ? `Update assistant memory (${action}: ${topic})` : `Update assistant memory (${action})`;
  }
  if (pending.tool === "propose_draft") {
    const draft = asObject(args?.draft);
    const title = typeof draft?.title === "string" && draft.title.trim() ? draft.title.trim() : undefined;
    const summary = typeof draft?.summary === "string" && draft.summary.trim() ? draft.summary.trim() : undefined;
    return ["Review proposed draft", ...(title ? [title] : []), ...(summary ? [summary] : [])].join("\n\n");
  }
  return `Approve ${pending.tool}`;
}

function summarizeSettlement(resolution: ApprovalSettledResolution): string {
  if (resolution.skipped) return "Skipped in Pol";
  const answer = resolution.answer?.trim();
  if (answer) return answer.slice(0, 120);
  return resolution.allow ? "Approved" : "Declined";
}

function normalizePlatform(raw: string): AgentImPlatformId {
  const clean = raw.trim().toLowerCase();
  if (clean === "telegram") return "telegram";
  throw new SvcFailure("bad", "Unsupported messaging platform.");
}

function formatErrorForStorage(err: unknown): string {
  if (err instanceof TelegramApiError) return redactTelegramSecrets(err.message);
  if (err instanceof SvcFailure) return redactTelegramSecrets(err.message);
  return redactTelegramSecrets(err instanceof Error ? err.message : String(err));
}

export class ImConnectorService {
  private readonly connecting = new Set<string>();
  private readonly city: string;
  private readonly store: AgentStore;
  private readonly runner: ImConnectorRunner;
  private readonly isCoordinator: (did: string) => boolean;
  private readonly canUsePersonal: (did: string) => boolean;
  private readonly getCitySite?: () => string | undefined;
  private readonly getTelegramManagerBotUsernameFn?: () => string | undefined;
  private readonly getTelegramManagerTokenFn?: () => string | undefined;
  private readonly now: () => number;
  private readonly adapters = new Map<AgentImPlatformId, ImPlatformAdapter>();
  private readonly telegramAdapter: TelegramBotAdapter;
  private readonly inflight = new Set<Promise<void>>();
  private readonly inflightDeliveries = new Map<string, Promise<ImDeliveryOutcome>>();
  private readonly inflightApprovals = new Map<string, Promise<void>>();
  private disposed = false;

  constructor(opts: ImConnectorServiceOptions) {
    this.city = opts.city;
    this.store = opts.store;
    this.runner = opts.runner;
    this.isCoordinator = opts.isCoordinator;
    this.canUsePersonal = opts.canUsePersonal ?? opts.isCoordinator;
    if (opts.getCitySite) this.getCitySite = opts.getCitySite;
    if (opts.getTelegramManagerBotUsername) this.getTelegramManagerBotUsernameFn = opts.getTelegramManagerBotUsername;
    if (opts.getTelegramManagerToken) this.getTelegramManagerTokenFn = opts.getTelegramManagerToken;
    this.now = opts.now ?? Date.now;
    this.telegramAdapter = new TelegramBotAdapter({
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.getCitySite ? { getCitySite: opts.getCitySite } : {}),
    });
    this.registerAdapter(this.telegramAdapter);
  }

  registerAdapter(adapter: ImPlatformAdapter): void {
    this.adapters.set(adapter.platform, adapter);
  }

  managedTelegramBotUsername(): string | undefined {
    const raw = this.getTelegramManagerBotUsernameFn?.()?.trim().replace(/^@+/, "");
    return raw && /^[a-z][a-z0-9_]{1,28}bot$/i.test(raw) ? raw : undefined;
  }

  private telegramManagerToken(): string | undefined {
    const raw = this.getTelegramManagerTokenFn?.()?.trim();
    return raw || undefined;
  }

  private computeManagerWebhookSecret(managerToken: string): string {
    return sha256Hex(`pol-telegram-manager-webhook:${managerToken}`);
  }

  private resolveScope(
    asker: string,
    requestedOwner: string | undefined,
    rawBot: string | undefined,
    requireBot: true,
  ): { readonly owner: string; readonly bot: string };
  private resolveScope(
    asker: string,
    requestedOwner: string | undefined,
    rawBot: string | undefined,
    requireBot: false,
  ): { readonly owner: string; readonly bot?: string };
  private resolveScope(
    asker: string,
    requestedOwner: string | undefined,
    rawBot: string | undefined,
    requireBot: boolean,
  ): { readonly owner: string; readonly bot?: string } {
    const cleanOwner = requestedOwner?.trim();
    const cleanBot = rawBot?.trim();
    if (cleanOwner === this.city) {
      const owner = resolveJobOwner(this.city, asker, cleanOwner, this.isCoordinator);
      if (requireBot) {
        if (!cleanBot || cleanBot !== "city") {
          throw new SvcFailure("bad", 'City messaging channels must use bot "city".');
        }
        return { owner, bot: "city" };
      }
      if (cleanBot && cleanBot !== "city") {
        throw new SvcFailure("bad", 'City messaging channels must use bot "city".');
      }
      return { owner, ...(cleanBot ? { bot: cleanBot } : {}) };
    }
    const owner = requirePersonalBotOwner(this.city, asker, cleanOwner, this.canUsePersonal);
    if (cleanBot === "city") throw new SvcFailure("bad", "Choose the city channel first.");
    if (requireBot && !cleanBot) {
      throw new SvcFailure("bad", "Give a non-empty bot identifier.");
    }
    return { owner, ...(cleanBot ? { bot: cleanBot } : {}) };
  }

  private toPublicChannel(row: AgentImChannelRow): ImPublicChannel {
    const now = this.now();
    let claimUrl: string | undefined;
    let claimExpiresAt: number | undefined;
    let managedCreateUrl: string | undefined;
    if (row.status === "pending_claim") {
      const activeClaim = this.store.im.getActiveClaimForChannel(row.channelId, now);
      if (activeClaim) {
        claimExpiresAt = activeClaim.expiresAt;
        if (activeClaim.claimCode && row.botUsername) {
          claimUrl = `https://t.me/${encodeURIComponent(row.botUsername)}?start=claim_${encodeURIComponent(activeClaim.claimCode)}`;
        }
      }
      const managerUsername = this.managedTelegramBotUsername();
      if (row.managedSuggestedUsername && managerUsername && activeClaim) {
        managedCreateUrl = buildManagedCreateUrl(managerUsername, row.managedSuggestedUsername, row.botDisplayName ?? row.bot);
      }
    }
    return {
      platform: row.platform,
      bot: row.bot,
      owner: row.owner,
      enabled: row.enabled,
      inlineApproval: row.inlineApproval,
      notify: row.notify,
      routedBots: [...row.routedBots],
      status: row.status,
      ...(row.botUsername ? { botUsername: row.botUsername } : {}),
      ...(row.botDisplayName ? { botDisplayName: row.botDisplayName } : {}),
      ...(row.linkedAccountLabel ? { linkedAccountLabel: row.linkedAccountLabel } : {}),
      ...(row.chatTitle ? { chatTitle: row.chatTitle } : {}),
      ...(claimUrl ? { claimUrl } : {}),
      ...(claimExpiresAt !== undefined ? { claimExpiresAt } : {}),
      ...(managedCreateUrl ? { managedCreateUrl } : {}),
      ...(row.lastError ? { lastError: redactTelegramSecrets(row.lastError) } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  listChannels(
    asker: string,
    input: { readonly bot?: string; readonly owner?: string },
  ): { readonly channels: ImPublicChannel[]; readonly managedTelegramBotUsername?: string } {
    const scope = this.resolveScope(asker, input.owner, input.bot, false);
    const rows = this.store.im.listChannels(this.city, scope.owner, scope.bot);
    const managed = this.managedTelegramBotUsername();
    const hasManagerToken = this.telegramManagerToken() !== undefined;
    return {
      channels: rows.map((row) => this.toPublicChannel(row)),
      ...(managed && hasManagerToken ? { managedTelegramBotUsername: managed } : {}),
    };
  }

  async connectChannel(asker: string, input: ImConnectInput): Promise<{ readonly channel: ImPublicChannel }> {
    const platform = normalizePlatform(input.platform);
    const scope = this.resolveScope(asker, input.owner, input.bot, true);
    const keys = [JSON.stringify([scope.owner, scope.bot])];
    if (input.token) keys.push(`tg:${input.token.split(":")[0]?.trim()}`);
    if (input.username) keys.push(`managed:${input.username.trim().toLowerCase()}`);
    if (keys.some((key) => this.connecting.has(key))) throw new SvcFailure("busy", "Could not update messaging channel.");
    for (const key of keys) this.connecting.add(key);
    try {
      return await this.prepareChannel(asker, input, scope, platform);
    } finally {
      for (const key of keys) this.connecting.delete(key);
    }
  }

  private async prepareChannel(asker: string, input: ImConnectInput, scope: { owner: string; bot: string }, platform: AgentImPlatformId) {
    const publicSite = isPublicHttpsUrl(this.getCitySite?.());
    if (!publicSite) {
      throw new SvcFailure("busy", "Telegram requires a public HTTPS city URL.");
    }
    this.store.im.assertVaultAvailable();
    const mode = (input.mode?.trim().toLowerCase() || "token") as string;
    const now = this.now();
    const existing = this.store.im.getChannel(this.city, scope.owner, scope.bot, platform);

    if (mode === "reclaim") {
      if (!existing?.botToken || !existing.botUsername) {
        throw new SvcFailure("bad", "Connect a Telegram bot before refreshing the claim link.");
      }
      const claimCode = randomBytes(18).toString("base64url");
      this.store.im.createClaim({
        claimHash: sha256Hex(claimCode),
        channelId: existing.channelId,
        claimCode,
        polDid: asker,
        expiresAt: now + CLAIM_TTL_MS,
        now,
        replaceActive: true,
      });
      const updated = this.store.im.updateChannel(existing.channelId, {
        status: "pending_claim",
        lastError: null,
        updatedAt: now,
      });
      if (!updated) throw new SvcFailure("busy", "Could not update messaging channel.");
      return { channel: this.toPublicChannel(updated) };
    }

    if (existing?.status === "connected" || existing?.botToken) {
      throw new SvcFailure("bad", "Disconnect the current Telegram bot first.");
    }
    if (mode === "managed") {
      const managerUsername = this.managedTelegramBotUsername();
      const managerToken = this.telegramManagerToken();
      if (!managerUsername || !managerToken) {
        throw new SvcFailure("busy", "Telegram Managed Bots are not configured on this city.");
      }
      const suggestedUsername = input.username?.trim().toLowerCase() ?? makeManagedBotUsername(scope.bot);
      if (!validTelegramUsername(suggestedUsername)) throw new SvcFailure("bad", "Enter a valid Telegram bot username.");
      const label = input.botLabel?.trim() || scope.bot;
      if ([...label].length > 64) throw new SvcFailure("bad", "Use a bot name of up to 64 characters.");
      const duplicate = this.store.im.findPendingManagedChannel(this.city, platform, suggestedUsername);
      if (duplicate && duplicate.channelId !== existing?.channelId && this.store.im.getActiveClaimForChannel(duplicate.channelId, now)) {
        throw new SvcFailure("bad", "Choose another Telegram bot username.");
      }
      const managerClient = this.telegramAdapter.clientFor(managerToken);
      const managerSecret = this.computeManagerWebhookSecret(managerToken);
      try {
        await managerClient.setWebhook({
          url: `${publicSite}/.well-known/pol-agent-im/telegram-manager`,
          secretToken: managerSecret,
          allowedUpdates: ["managed_bot"],
        });
      } catch (err) {
        throw new SvcFailure("busy", formatErrorForStorage(err));
      }

      const channelId = existing?.channelId ?? randomBytes(12).toString("hex");
      const hookId = existing?.hookId ?? randomBytes(16).toString("hex");
      const webhookSecret = randomBytes(32).toString("hex");
      const saved = this.store.im.upsertChannel({
        channelId,
        hookId,
        city: this.city,
        owner: scope.owner,
        bot: scope.bot,
        platform,
        enabled: true,
        status: "pending_claim",
        botToken: null,
        webhookSecret,
        botUserId: null,
        botUsername: null,
        botDisplayName: label,
        linkedAccountLabel: null,
        targetChatId: null,
        targetThreadId: null,
        chatTitle: null,
        managedSuggestedUsername: suggestedUsername,
        lastError: null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      this.store.im.clearAllowedUsers(saved.channelId);
      this.store.im.createClaim({
        claimHash: sha256Hex(`managed:${saved.channelId}:${suggestedUsername}`),
        channelId: saved.channelId,
        claimCode: "",
        polDid: asker,
        expiresAt: now + CLAIM_TTL_MS,
        now,
        replaceActive: true,
      });
      return { channel: this.toPublicChannel(saved) };
    }

    if (mode !== "token") {
      throw new SvcFailure("bad", "Mode must be token, managed, or reclaim.");
    }

    const token = input.token?.trim() ?? "";
    if (!token || !TELEGRAM_TOKEN_RE.test(token)) {
      throw new SvcFailure("bad", "Enter a valid Telegram bot token.");
    }

    const client = this.telegramAdapter.clientFor(token);
    let me: TelegramUser;
    try {
      me = await client.getMe();
    } catch (err) {
      throw new SvcFailure("bad", formatErrorForStorage(err));
    }
    if (this.store.im.hasBotIdentity(platform, String(me.id))) throw new SvcFailure("bad", "This Telegram bot is already connected.");
    const botUsername = me.username?.trim().replace(/^@+/, "");
    if (!botUsername) {
      throw new SvcFailure("bad", "The Telegram bot must have a username.");
    }
    const botDisplayName = [me.first_name?.trim(), me.last_name?.trim()].filter(Boolean).join(" ").trim() || botUsername;
    const channelId = existing?.channelId ?? randomBytes(12).toString("hex");
    const hookId = existing?.hookId ?? randomBytes(16).toString("hex");
    const webhookSecret = randomBytes(32).toString("hex");
    const webhookUrl = `${publicSite}/.well-known/pol-agent-im/telegram/${hookId}`;

    try {
      await client.setWebhook({
        url: webhookUrl,
        secretToken: webhookSecret,
      });
    } catch (err) {
      throw new SvcFailure("busy", formatErrorForStorage(err));
    }

    const saved = this.store.im.upsertChannel({
      channelId,
      hookId,
      city: this.city,
      owner: scope.owner,
      bot: scope.bot,
      platform,
      enabled: true,
      status: "pending_claim",
      botToken: token,
      webhookSecret,
      botUserId: String(me.id),
      botUsername,
      botDisplayName,
      linkedAccountLabel: null,
      targetChatId: null,
      targetThreadId: null,
      chatTitle: null,
      managedSuggestedUsername: null,
      lastError: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    this.store.im.clearAllowedUsers(saved.channelId);

    const claimCode = randomBytes(18).toString("base64url");
    this.store.im.createClaim({
      claimHash: sha256Hex(claimCode),
      channelId: saved.channelId,
      claimCode,
      polDid: asker,
      expiresAt: now + CLAIM_TTL_MS,
      now,
      replaceActive: true,
    });

    return { channel: this.toPublicChannel(saved) };
  }

  toggleChannel(
    asker: string,
    input: { readonly platform: string; readonly bot: string; readonly owner?: string; readonly enabled: boolean },
  ): { readonly channel: ImPublicChannel } {
    const platform = normalizePlatform(input.platform);
    const scope = this.resolveScope(asker, input.owner, input.bot, true);
    const existing = this.store.im.getChannel(this.city, scope.owner, scope.bot, platform);
    if (!existing) throw new SvcFailure("none", "Messaging channel not found.");
    const updated = this.store.im.updateChannel(existing.channelId, {
      enabled: input.enabled,
      updatedAt: this.now(),
    });
    if (!updated) throw new SvcFailure("none", "Messaging channel not found.");
    return { channel: this.toPublicChannel(updated) };
  }

  async disconnectChannel(
    asker: string,
    input: { readonly platform: string; readonly bot: string; readonly owner?: string },
  ): Promise<{ readonly disconnected: boolean }> {
    const platform = normalizePlatform(input.platform);
    const scope = this.resolveScope(asker, input.owner, input.bot, true);
    const existing = this.store.im.getChannel(this.city, scope.owner, scope.bot, platform);
    if (!existing) return { disconnected: false };
    const adapter = this.adapters.get(platform);
    if (adapter && existing.botToken) {
      try {
        await adapter.disconnect(existing);
      } catch {
        undefined;
      }
    }
    const deleted = this.store.im.deleteChannelCascade(existing.channelId);
    return { disconnected: deleted };
  }

  route(): {
    readonly path: string;
    readonly methods: readonly string[];
    handle(req: Request, rest: string): Promise<Response>;
  } {
    return {
      path: AGENT_IM_MOUNT_PATH,
      methods: AGENT_IM_METHODS,
      handle: (req, rest) => this.handleHttp(req, rest),
    };
  }

  async handleHttp(req: Request, rest?: string): Promise<Response> {
    if (req.method !== "POST") return jsonResponse(405, { ok: false, error: "Method not allowed." });
    const subpath = normalizeImSubpath(req.url, rest);
    const rawText = await req.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_WEBHOOK_BODY_BYTES) {
      return jsonResponse(413, { ok: false, error: "Payload too large." });
    }
    let parsed: unknown;
    try {
      parsed = rawText.trim() ? JSON.parse(rawText) : {};
    } catch {
      return jsonResponse(400, { ok: false, error: "Invalid JSON payload." });
    }
    const body = asObject(parsed);
    if (!body) return jsonResponse(400, { ok: false, error: "Payload must be a JSON object." });
    const secretHeader = req.headers.get("x-telegram-bot-api-secret-token") ?? undefined;

    try {
      if (subpath === "telegram-manager") {
        return await this.handleTelegramManagerWebhook(body, secretHeader);
      }
      if (subpath.startsWith("telegram/")) {
        const hookId = subpath.slice("telegram/".length);
        if (!hookId || hookId.includes("/")) return jsonResponse(404, { ok: false, error: "Not found." });
        return await this.handleTelegramChannelWebhook(hookId, body, secretHeader);
      }
    } catch (error) {
      if (error instanceof ImVaultUnavailable) return jsonResponse(503, { ok: false, error: error.message });
      throw error;
    }
    return jsonResponse(404, { ok: false, error: "Not found." });
  }

  private async handleTelegramManagerWebhook(body: Record<string, unknown>, secretHeader: string | undefined): Promise<Response> {
    const managerToken = this.telegramManagerToken();
    if (!managerToken) return jsonResponse(404, { ok: false, error: "Not found." });
    const expectedSecret = this.computeManagerWebhookSecret(managerToken);
    if (!verifyTelegramSecret(expectedSecret, secretHeader)) {
      return jsonResponse(401, { ok: false, error: "Unauthorized." });
    }
    const update = parseTelegramUpdate(body);
    if (!update) return jsonResponse(200, { ok: true });
    const now = this.now();
    if (!this.store.im.recordUpdateOnce("__telegram_manager__", String(update.update_id), now)) {
      return jsonResponse(200, { ok: true });
    }
    if (!update.managed_bot) return jsonResponse(200, { ok: true });
    await this.processManagedBotUpdate(managerToken, update.managed_bot, now);
    return jsonResponse(200, { ok: true });
  }

  private async processManagedBotUpdate(managerToken: string, managed: TelegramManagedBotUpdated, now: number): Promise<void> {
    const botUsername = managed.bot.username?.trim().replace(/^@+/, "");
    if (!botUsername) return;
    const channel = this.store.im.findPendingManagedChannel(this.city, "telegram", botUsername);
    if (!channel?.enabled) return;
    const activeClaim = this.store.im.getActiveClaimForChannel(channel.channelId, now);
    if (!activeClaim || activeClaim.expiresAt <= now || !this.canAct(channel, activeClaim.polDid)) return;
    const publicSite = isPublicHttpsUrl(this.getCitySite?.());
    if (!publicSite) return;

    const managerClient = this.telegramAdapter.clientFor(managerToken);
    let managedToken: string;
    try {
      managedToken = await managerClient.getManagedBotToken(managed.bot.id);
    } catch (err) {
      this.store.im.updateChannel(channel.channelId, {
        status: "error",
        lastError: formatErrorForStorage(err),
        updatedAt: now,
      });
      return;
    }

    if (this.store.im.hasBotIdentity("telegram", String(managed.bot.id))) return;
    const pending = this.store.im.findPendingManagedChannel(this.city, "telegram", botUsername);
    if (!pending?.enabled || pending.channelId !== channel.channelId || pending.webhookSecret !== channel.webhookSecret) return;
    const newBotClient = this.telegramAdapter.clientFor(managedToken);
    try {
      await newBotClient.setWebhook({
        url: `${publicSite}/.well-known/pol-agent-im/telegram/${channel.hookId}`,
        secretToken: channel.webhookSecret,
      });
    } catch (err) {
      this.store.im.updateChannel(channel.channelId, {
        status: "error",
        lastError: formatErrorForStorage(err),
        updatedAt: now,
      });
      return;
    }

    const fresh = this.store.im.getActiveClaimForChannel(channel.channelId, this.now());
    if (fresh?.claimHash !== activeClaim.claimHash || !this.canAct(channel, activeClaim.polDid)) return;
    const botDisplay = [managed.bot.first_name?.trim(), managed.bot.last_name?.trim()].filter(Boolean).join(" ").trim() || botUsername;
    const claimCode = randomBytes(18).toString("base64url");
    this.store.transaction(() => {
      this.store.im.updateChannel(channel.channelId, {
        botToken: managedToken,
        botUserId: String(managed.bot.id),
        botUsername,
        botDisplayName: botDisplay,
        linkedAccountLabel: null,
        targetChatId: null,
        targetThreadId: null,
        managedSuggestedUsername: null,
        status: "pending_claim",
        lastError: null,
        updatedAt: now,
      });
      this.store.im.createClaim({
        claimHash: sha256Hex(claimCode),
        channelId: channel.channelId,
        claimCode,
        polDid: activeClaim.polDid,
        expiresAt: now + CLAIM_TTL_MS,
        now,
        replaceActive: true,
      });
    });
  }

  private canAct(channel: AgentImChannelRow, did: string): boolean {
    return (channel.owner === this.city || channel.owner === did) && this.isCoordinator(did);
  }

  private async handleTelegramChannelWebhook(
    hookId: string,
    body: Record<string, unknown>,
    secretHeader: string | undefined,
  ): Promise<Response> {
    const channel = this.store.im.getChannelByHookId(this.city, "telegram", hookId);
    if (!channel) return jsonResponse(404, { ok: false, error: "Not found." });
    if (!verifyTelegramSecret(channel.webhookSecret, secretHeader)) {
      return jsonResponse(401, { ok: false, error: "Unauthorized." });
    }
    const update = parseTelegramUpdate(body);
    if (!update) return jsonResponse(200, { ok: true });
    const now = this.now();
    if (!this.store.im.recordUpdateOnce(channel.channelId, String(update.update_id), now)) {
      return jsonResponse(200, { ok: true });
    }
    if (!channel.enabled) return jsonResponse(200, { ok: true });

    if (update.message) {
      await this.handleInboundTelegramMessage(channel, update.update_id, update.message, now);
      return jsonResponse(200, { ok: true });
    }
    if (update.callback_query) {
      await this.handleInboundTelegramCallback(channel, update.callback_query);
      return jsonResponse(200, { ok: true });
    }
    return jsonResponse(200, { ok: true });
  }

  private async handleInboundTelegramMessage(
    channel: AgentImChannelRow,
    updateId: number,
    message: TelegramMessage,
    now: number,
  ): Promise<void> {
    if (!message.from || message.from.is_bot === true) return;
    if (channel.owner !== this.city && (message.chat.type !== "private" || message.chat.id !== message.from.id)) return;
    const rawText = (message.text ?? message.caption ?? "").trim();
    if (!rawText || redactTelegramSecrets(rawText) !== rawText) return;

    const chatId = String(message.chat.id);
    const threadId = normalizeTelegramThreadId(message.chat.type, message.message_thread_id);
    const claimMatch = CLAIM_COMMAND_RE.exec(rawText);
    if (claimMatch?.[1]) {
      await this.handleClaimCommand(channel, message, claimMatch[1], chatId, threadId, now);
      return;
    }

    const allowed = this.store.im.getAllowedUser(channel.channelId, String(message.from.id));
    if (channel.status !== "connected" || !allowed || !this.canAct(channel, allowed.polDid)) return;

    if (channel.owner !== this.city && message.chat.type === "private") {
      if (channel.targetChatId !== chatId || channel.targetThreadId !== undefined) {
        this.store.im.updateChannel(channel.channelId, {
          targetChatId: chatId,
          targetThreadId: null,
          updatedAt: now,
        });
      }
    }

    const replyToMessageId = String(message.message_id);
    if (channel.owner !== this.city) {
      const botHead = this.store.getBotHead(this.city, channel.owner, channel.bot);
      const candidate = botHead?.homeJobId ? this.store.getJob(botHead.homeJobId) : undefined;
      const homeJob = candidate && personalChat(candidate, this.city, channel.owner, channel.bot) ? candidate : undefined;
      if (
        homeJob &&
        (homeJob.state === "queued" || homeJob.state === "running" || homeJob.state === "waiting_approval") &&
        (!this.personalRoute(homeJob, channel, chatId) || (homeJob.state === "waiting_approval" && !channel.inlineApproval))
      ) {
        await this.deliverCard(
          channel,
          { chatId, replyToMessageId },
          {
            operationId: `busy:${channel.channelId}:${updateId}`,
            text: "Finish the current task in Pol before continuing here.",
          },
        );
        return;
      }
      if (
        homeJob &&
        homeJob.state === "waiting_approval" &&
        homeJob.question &&
        homeJob.question.options.length === 0 &&
        !homeJob.question.callId.startsWith("inputs-")
      ) {
        this.store.im.setJobRoute({
          jobId: homeJob.id,
          channelId: channel.channelId,
          chatId,
          ...(threadId !== undefined ? { threadId } : {}),
          replyToMessageId,
          updatedAt: now,
        });
        this.runner.approve(allowed.polDid, {
          job: homeJob.id,
          callId: homeJob.question.callId,
          allow: true,
          input: JSON.stringify({ answer: rawText }),
        });
        await this.store.persist();
        return;
      }
      if (homeJob) {
        await this.runner.sayChat(allowed.polDid, homeJob.id, rawText);
        this.store.im.setJobRoute({
          jobId: homeJob.id,
          channelId: channel.channelId,
          chatId,
          ...(threadId !== undefined ? { threadId } : {}),
          replyToMessageId,
          updatedAt: now,
        });
        return;
      }
      const started = await this.runner.startChat(allowed.polDid, {
        id: `tg_${channel.channelId}_${updateId}`,
        bot: channel.bot,
        continueBot: true,
        role: "general",
        ask: rawText,
      });
      this.store.im.setJobRoute({
        jobId: started.job,
        channelId: channel.channelId,
        chatId,
        ...(threadId !== undefined ? { threadId } : {}),
        replyToMessageId,
        updatedAt: now,
      });
      return;
    }

    const started = await this.runner.startChat(allowed.polDid, {
      id: `tg_${channel.channelId}_${updateId}`,
      owner: this.city,
      role: "clerk",
      ask: rawText,
    });
    this.store.im.setJobRoute({
      jobId: started.job,
      channelId: channel.channelId,
      chatId,
      ...(threadId !== undefined ? { threadId } : {}),
      replyToMessageId,
      updatedAt: now,
    });
  }

  private async handleClaimCommand(
    channel: AgentImChannelRow,
    message: TelegramMessage,
    claimCode: string,
    chatId: string,
    threadId: number | undefined,
    now: number,
  ): Promise<void> {
    if (!message.from) return;
    const claimHash = sha256Hex(claimCode);
    const claim = this.store.im.getClaimByHash(claimHash);
    if (!claim || claim.channelId !== channel.channelId || claim.usedAt !== undefined || now >= claim.expiresAt) {
      return;
    }
    if (!claim.claimCode || !this.canAct(channel, claim.polDid)) {
      return;
    }
    const consumed = this.store.im.markClaimUsed(claimHash, now);
    if (!consumed) return;

    const userLabel = formatTelegramUserLabel(message.from);
    if (channel.owner === this.city) {
      this.store.im.upsertAllowedUser({
        channelId: channel.channelId,
        platformUserId: String(message.from.id),
        polDid: claim.polDid,
        accountLabel: userLabel,
        now,
      });
    } else {
      this.store.im.replaceAllowedUser({
        channelId: channel.channelId,
        platformUserId: String(message.from.id),
        polDid: channel.owner,
        accountLabel: userLabel,
        now,
      });
    }

    const updated = this.store.im.updateChannel(channel.channelId, {
      targetChatId: chatId,
      targetThreadId: threadId ?? null,
      chatTitle: message.chat.title?.trim() || null,
      linkedAccountLabel: userLabel,
      status: "connected",
      lastError: null,
      updatedAt: now,
    });
    if (updated?.botToken) {
      try {
        const client = this.telegramAdapter.clientFor(updated.botToken);
        await client.sendMessage({
          chatId,
          text: "Connected to Pol.",
          replyToMessageId: message.message_id,
          ...(threadId !== undefined ? { messageThreadId: threadId } : {}),
        });
      } catch {
        undefined;
      }
    }
  }

  private personalRoute(job: AgentJobRow, channel: AgentImChannelRow, chatId: string): boolean {
    if (!personalChat(job, this.city, channel.owner, channel.bot)) return false;
    const route = this.store.im.getJobRoute(job.id);
    return route?.channelId === channel.channelId && route.chatId === chatId && channel.targetChatId === chatId;
  }

  private async handleInboundTelegramCallback(channel: AgentImChannelRow, cb: TelegramCallbackQuery): Promise<void> {
    if (cb.from.is_bot || cb.message?.chat.type !== "private" || cb.message.chat.id !== cb.from.id) return;
    const match = CALLBACK_TOKEN_RE.exec(cb.data ?? "");
    if (!match?.[1]) return;
    const token = match[1];
    const row = this.store.im.getCallback(token);
    if (!row || row.channelId !== channel.channelId) return;
    if (String(cb.message?.chat.id ?? "") !== row.chatId) return;
    const job = this.store.getOwnedJob(this.city, channel.owner, row.jobId);
    if (!job || !personalChat(job, this.city, channel.owner, channel.bot)) return;
    if (row.settledAt === undefined && (!channel.inlineApproval || !this.personalRoute(job, channel, row.chatId))) return;

    const allowed = this.store.im.getAllowedUser(channel.channelId, String(cb.from.id));
    if (channel.status !== "connected" || !allowed || !this.canAct(channel, allowed.polDid)) return;

    const pending = row.settledAt === undefined && job.state === "waiting_approval" && job.pending?.callId === row.callId;
    if (pending) {
      this.runner.approve(allowed.polDid, {
        job: row.jobId,
        callId: row.callId,
        allow: row.allow,
        ...(row.answerJson !== undefined ? { input: row.answerJson } : {}),
      });
    }
    await this.store.persist();
    if (channel.botToken) {
      const client = this.telegramAdapter.clientFor(channel.botToken);
      await client.answerCallbackQuery(cb.id, { text: pending ? row.label : "Already settled." }).catch(() => undefined);
    }
  }

  private resolveTargetForJob(job: AgentJobRow):
    | {
        readonly channel: AgentImChannelRow;
        readonly chatId: string;
        readonly threadId?: number;
        readonly replyToMessageId?: string;
        readonly fromRoute: boolean;
      }
    | undefined {
    if (
      job.city !== this.city ||
      (job.owner !== this.city && (!this.isCoordinator(job.owner) || !personalChat(job, this.city, job.owner, job.bot)))
    )
      return;
    const botKey = job.bot ?? "city";
    try {
      const route = this.store.im.getJobRoute(job.id);
      if (route) {
        const routedChannel = this.store.im.getChannelById(route.channelId);
        if (
          routedChannel?.enabled &&
          routedChannel.status === "connected" &&
          routedChannel.botToken &&
          routedChannel.city === job.city &&
          routedChannel.owner === job.owner &&
          routedChannel.bot === botKey &&
          (job.owner === this.city || route.chatId === routedChannel.targetChatId)
        ) {
          return {
            channel: routedChannel,
            chatId: route.chatId,
            ...(route.threadId !== undefined ? { threadId: route.threadId } : {}),
            ...(route.replyToMessageId !== undefined ? { replyToMessageId: route.replyToMessageId } : {}),
            fromRoute: true,
          };
        }
      }
      const channels = this.store.im.listEnabledConnectedChannels(job.city, job.owner, botKey);
      const channel = channels.find((c) => Boolean(c.botToken && c.targetChatId));
      if (!channel?.targetChatId || channel.notify === "reply") return undefined;
      return {
        channel,
        chatId: channel.targetChatId,
        ...(channel.targetThreadId !== undefined ? { threadId: channel.targetThreadId } : {}),
        fromRoute: false,
      };
    } catch (error) {
      if (error instanceof ImVaultUnavailable) return;
      throw error;
    }
  }

  async deliverCard(
    channel: AgentImChannelRow,
    target: ImDeliveryTarget,
    card: ImOutboundCard,
    jobId?: string,
  ): Promise<ImDeliveryOutcome> {
    const key = JSON.stringify([channel.channelId, card.operationId]);
    const active = this.inflightDeliveries.get(key);
    if (active) return { ...(await active), skipped: true };
    const delivery = this.deliverOnce(channel, target, card, jobId);
    this.inflightDeliveries.set(key, delivery);
    try {
      return await delivery;
    } finally {
      this.inflightDeliveries.delete(key);
    }
  }

  private async deliverOnce(
    channel: AgentImChannelRow,
    target: ImDeliveryTarget,
    card: ImOutboundCard,
    jobId?: string,
  ): Promise<ImDeliveryOutcome> {
    const adapter = this.adapters.get(channel.platform);
    if (!adapter) return { status: "failed", error: "Messaging adapter unavailable." };
    const receipt = { operationId: card.operationId, channelId: channel.channelId, ...(jobId !== undefined ? { jobId } : {}) };
    const existing = this.store.transaction(() => {
      const row = this.store.im.getReceipt(card.operationId);
      if (row && (row.channelId !== channel.channelId || row.status !== "failed")) return row;
      this.store.im.saveReceipt({ ...receipt, status: "uncertain", updatedAt: this.now() });
    });
    if (existing) {
      if (existing.channelId !== channel.channelId) return { status: "failed", skipped: true };
      return {
        status: existing.status,
        ...(existing.platformMessageId !== undefined ? { messageId: existing.platformMessageId } : {}),
        ...(existing.error !== undefined ? { error: existing.error } : {}),
        skipped: true,
      };
    }
    try {
      const sent = await adapter.sendCard(channel, target, card);
      if (channel.platform === "telegram" && !/^[1-9]\d*$/.test(sent.messageId)) throw new Error("Telegram did not confirm delivery.");
      const now = this.now();
      this.store.im.saveReceipt({
        ...receipt,
        status: "confirmed",
        platformMessageId: sent.messageId,
        updatedAt: now,
      });
      if (channel.lastError) {
        this.store.im.updateChannel(channel.channelId, { lastError: null, updatedAt: now });
      }
      return { status: "confirmed", messageId: sent.messageId };
    } catch (err) {
      const now = this.now();
      const safeError = formatErrorForStorage(err);
      const uncertain =
        err instanceof TelegramApiError
          ? err.status < 400 || err.status === 408 || err.status >= 500 || chunkTelegramText(card.text).length > 1
          : !(err instanceof SvcFailure);
      const status: ImReceiptStatus = uncertain ? "uncertain" : "failed";
      this.store.im.saveReceipt({
        ...receipt,
        status,
        error: safeError,
        updatedAt: now,
      });
      this.store.im.updateChannel(channel.channelId, { lastError: safeError, updatedAt: now });
      return { status, error: safeError };
    }
  }

  private track(work: Promise<void>): void {
    this.inflight.add(work);
    void work.finally(() => {
      this.inflight.delete(work);
    });
  }

  onApprovalParked(job: AgentJobRow, pending: PendingApproval, question?: OwnerQuestion): void {
    if (this.disposed) return;
    const target = this.resolveTargetForJob(job);
    if (!target) return;
    const key = `${job.id}:${pending.callId}`;
    if (this.inflightApprovals.has(key)) return;
    const task = (async () => {
      const operationId = `approval:${target.channel.channelId}:${job.id}:${pending.callId}`;
      const pendingCallbacks: Array<{
        readonly token: string;
        readonly label: string;
        readonly allow: boolean;
        readonly answerJson?: string;
      }> = [];
      let text: string;
      let options: ImOutboundOption[] | undefined;
      let openUrl: ImOutboundOpenUrl | undefined;

      if (!target.channel.inlineApproval || !this.personalRoute(job, target.channel, target.chatId)) {
        text = "Review this request in Pol.";
        const publicSite = isPublicHttpsUrl(this.getCitySite?.());
        if (publicSite) openUrl = { label: "Open in Pol", url: `${publicSite}/demos` };
      } else if (question && question.options.length > 0) {
        text = question.prompt.trim() || "Choose an option to continue.";
        options = [];
        for (const rawOption of question.options.slice(0, MAX_APPROVAL_OPTIONS)) {
          const token = randomBytes(12).toString("hex");
          const label = rawOption.trim().slice(0, 60) || "Option";
          const callbackData = `pol1:${token}`;
          options.push({ label, callbackData });
          pendingCallbacks.push({
            token,
            label,
            allow: true,
            answerJson: JSON.stringify({ answer: rawOption }),
          });
        }
      } else if (question && question.options.length === 0) {
        const prompt = question.prompt.trim() || "Input required to continue.";
        if (pending.callId.startsWith("inputs-")) {
          text = prompt;
          const publicSite = isPublicHttpsUrl(this.getCitySite?.());
          if (publicSite) {
            openUrl = { label: "Open in Pol", url: `${publicSite}/demos` };
          }
        } else {
          text = `${prompt}\n\nReply directly to continue.`;
        }
      } else {
        text = formatApprovalPrompt(pending);
        const approveToken = randomBytes(12).toString("hex");
        const declineToken = randomBytes(12).toString("hex");
        options = [
          { label: "Approve", callbackData: `pol1:${approveToken}` },
          { label: "Decline", callbackData: `pol1:${declineToken}` },
        ];
        pendingCallbacks.push(
          { token: approveToken, label: "Approve", allow: true },
          { token: declineToken, label: "Decline", allow: false },
        );
      }

      const delivered = await this.deliverCard(
        target.channel,
        {
          chatId: target.chatId,
          ...(target.threadId !== undefined ? { threadId: target.threadId } : {}),
          ...(target.replyToMessageId !== undefined ? { replyToMessageId: target.replyToMessageId } : {}),
        },
        {
          operationId,
          text,
          ...(options ? { options } : {}),
          ...(openUrl ? { openUrl } : {}),
        },
        job.id,
      );

      const deliveredMessageId = delivered.messageId;
      if (!delivered.skipped && delivered.status === "confirmed" && deliveredMessageId && pendingCallbacks.length > 0) {
        const now = this.now();
        this.store.im.saveCallbacks(
          pendingCallbacks.map((cb) => ({
            token: cb.token,
            channelId: target.channel.channelId,
            jobId: job.id,
            callId: pending.callId,
            chatId: target.chatId,
            messageId: deliveredMessageId,
            ...(target.threadId !== undefined ? { threadId: target.threadId } : {}),
            promptText: text,
            label: cb.label,
            allow: cb.allow,
            ...(cb.answerJson !== undefined ? { answerJson: cb.answerJson } : {}),
            createdAt: now,
          })),
        );
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        if (this.inflightApprovals.get(key) === task) {
          this.inflightApprovals.delete(key);
        }
      });
    this.inflightApprovals.set(key, task);
    this.track(task);
  }

  onApprovalSettled(job: AgentJobRow, callId: string, resolution: ApprovalSettledResolution): void {
    if (this.disposed || job.city !== this.city || (job.owner !== this.city && !personalChat(job, this.city, job.owner, job.bot))) return;
    const key = `${job.id}:${callId}`;
    const target = this.resolveTargetForJob(job);
    const personal = target?.channel.inlineApproval && this.personalRoute(job, target.channel, target.chatId) ? target : undefined;
    const summary = personal ? summarizeSettlement(resolution) : "Reviewed in Pol.";
    const task = (async () => {
      await this.store.persist();
      const pendingSend = this.inflightApprovals.get(key);
      if (pendingSend) await pendingSend;
      const targets = this.store.im.settleCallbacksAtomically(job.id, callId, summary, this.now());
      for (const item of targets) {
        const channel = this.store.im.getChannelById(item.channelId);
        if (!channel?.botToken || !channel.enabled || channel.status !== "connected") continue;
        if (channel.city !== job.city || channel.owner !== job.owner || channel.bot !== (job.bot ?? "city")) continue;
        if (channel.owner !== this.city && (!this.isCoordinator(channel.owner) || item.chatId !== channel.targetChatId)) continue;
        const adapter = this.adapters.get(channel.platform);
        if (!adapter) continue;
        await adapter
          .editCard(channel, {
            chatId: item.chatId,
            messageId: item.messageId,
            text:
              personal?.channel.channelId === item.channelId && personal.chatId === item.chatId
                ? `${item.promptText}\n\n✓ ${summary}`
                : "Reviewed in Pol.",
          })
          .catch(() => undefined);
      }
    })().catch(() => undefined);
    this.track(task);
  }

  onTurnFinished(job: AgentJobRow, outcome: TurnFinishedOutcome): void {
    if (this.disposed) return;
    const target = this.resolveTargetForJob(job);
    this.store.im.clearJobRoute(job.id);
    if (!target) return;
    const hasDraft = Boolean(outcome.deliverables?.length);
    let text: string;
    if (outcome.state === "done") {
      const reply = outcome.text?.trim();
      if (target.fromRoute && job.owner !== this.city && job.owner === job.asker && reply) text = reply;
      else if (hasDraft) text = "Draft ready for review in Pol.";
      else if ((target.fromRoute || target.channel.notify === "all") && reply) text = "Task completed in Pol.";
      else return;
    } else {
      const isRoutineOrTelegram = target.fromRoute || job.queuedRoutine || this.store.hasBackgroundOrigin(job.id);
      if (!isRoutineOrTelegram) return;
      text = outcome.state === "stopped" ? "Task stopped." : "Task failed.";
    }

    let openUrl: ImOutboundOpenUrl | undefined;
    if (hasDraft && job.owner !== job.city) {
      const publicSite = isPublicHttpsUrl(this.getCitySite?.());
      if (publicSite) {
        openUrl = { label: "Open in Pol", url: `${publicSite}/demos` };
      }
    }

    const turnSeq = this.store.peekJob(job.id)?.inputSeq ?? job.inputSeq;
    const operationId = `turn:${target.channel.channelId}:${job.id}:${turnSeq}`;
    const task = this.deliverCard(
      target.channel,
      {
        chatId: target.chatId,
        ...(target.threadId !== undefined ? { threadId: target.threadId } : {}),
        ...(target.replyToMessageId !== undefined ? { replyToMessageId: target.replyToMessageId } : {}),
      },
      {
        operationId,
        text,
        ...(openUrl ? { openUrl } : {}),
      },
      job.id,
    )
      .then(() => undefined)
      .catch(() => undefined);
    this.track(task);
  }

  async drain(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.allSettled([...this.inflight]);
    }
  }

  dispose(): void {
    this.disposed = true;
  }
}
