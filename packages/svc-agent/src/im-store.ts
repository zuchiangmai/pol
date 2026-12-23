import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AgentImChannelStatus, AgentImPlatformId } from "@pol/contract/svc/agent";
import { readKey, SvcFailure } from "@pol/svc-kit";
import type { AgentStore } from "./store.ts";

export type ImReceiptStatus = "confirmed" | "failed" | "uncertain";

export interface ImPreferences {
  readonly inlineApproval: boolean;
  readonly notify: "review" | "all" | "reply";
  readonly routedBots: readonly string[];
}

export interface AgentImChannelRow extends ImPreferences {
  readonly channelId: string;
  readonly hookId: string;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly platform: AgentImPlatformId;
  readonly enabled: boolean;
  readonly status: AgentImChannelStatus;
  readonly botToken?: string;
  readonly webhookSecret: string;
  readonly botUserId?: string;
  readonly botUsername?: string;
  readonly botDisplayName?: string;
  readonly linkedAccountLabel?: string;
  readonly targetChatId?: string;
  readonly targetThreadId?: number;
  readonly chatTitle?: string;
  readonly managedSuggestedUsername?: string;
  readonly lastError?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface UpsertImChannelInput {
  readonly channelId: string;
  readonly hookId: string;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly platform: AgentImPlatformId;
  readonly enabled: boolean;
  readonly status: AgentImChannelStatus;
  readonly botToken?: string | null;
  readonly webhookSecret: string;
  readonly botUserId?: string | null;
  readonly botUsername?: string | null;
  readonly botDisplayName?: string | null;
  readonly linkedAccountLabel?: string | null;
  readonly targetChatId?: string | null;
  readonly targetThreadId?: number | null;
  readonly chatTitle?: string | null;
  readonly managedSuggestedUsername?: string | null;
  readonly lastError?: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface UpdateImChannelPatch extends Partial<ImPreferences> {
  readonly enabled?: boolean;
  readonly status?: AgentImChannelStatus;
  readonly botToken?: string | null;
  readonly webhookSecret?: string;
  readonly botUserId?: string | null;
  readonly botUsername?: string | null;
  readonly botDisplayName?: string | null;
  readonly linkedAccountLabel?: string | null;
  readonly targetChatId?: string | null;
  readonly targetThreadId?: number | null;
  readonly chatTitle?: string | null;
  readonly managedSuggestedUsername?: string | null;
  readonly lastError?: string | null;
  readonly updatedAt: number;
}

export interface AgentImAllowedUserRow {
  readonly channelId: string;
  readonly platformUserId: string;
  readonly polDid: string;
  readonly accountLabel?: string;
  readonly createdAt: number;
}

export interface AgentImClaimRow {
  readonly claimHash: string;
  readonly channelId: string;
  readonly claimCode: string;
  readonly polDid: string;
  readonly expiresAt: number;
  readonly usedAt?: number;
  readonly createdAt: number;
}

export interface AgentImCallbackRow {
  readonly token: string;
  readonly channelId: string;
  readonly jobId: string;
  readonly callId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly threadId?: number;
  readonly promptText: string;
  readonly label: string;
  readonly allow: boolean;
  readonly answerJson?: string;
  readonly settledAt?: number;
  readonly settledSummary?: string;
  readonly createdAt: number;
}

export interface AgentImReceiptRow {
  readonly operationId: string;
  readonly channelId: string;
  readonly jobId?: string;
  readonly status: ImReceiptStatus;
  readonly platformMessageId?: string;
  readonly error?: string;
  readonly updatedAt: number;
}

export interface AgentImJobRouteRow {
  readonly jobId: string;
  readonly channelId: string;
  readonly chatId: string;
  readonly threadId?: number;
  readonly replyToMessageId?: string;
  readonly updatedAt: number;
}

export interface SettledImCardTarget {
  readonly channelId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly promptText: string;
}

const UPDATE_RETENTION_MS = 7 * 86_400_000;
const MAX_UPDATES_PER_CHANNEL = 1024;

function parsePlatform(raw: unknown): AgentImPlatformId {
  return raw === "telegram" ? "telegram" : "telegram";
}

function parseStatus(raw: unknown): AgentImChannelStatus {
  if (raw === "connected" || raw === "error" || raw === "pending_claim") return raw;
  return "pending_claim";
}

function parseReceiptStatus(raw: unknown): ImReceiptStatus {
  if (raw === "confirmed" || raw === "failed" || raw === "uncertain") return raw;
  return "uncertain";
}

export class ImVaultUnavailable extends SvcFailure {
  constructor() {
    super("busy", "Messaging credentials are unavailable.");
  }
}

class ImVault {
  readonly #key: Buffer | undefined;

  constructor(persistent: boolean) {
    const configured = readKey("POL_AGENT_IM_VAULT_KEY");
    if (!persistent) this.#key = randomBytes(32);
    else if (configured && /^[a-f0-9]{64}$/i.test(configured)) this.#key = Buffer.from(configured, "hex");
  }

  hasKey(): boolean {
    return this.#key !== undefined;
  }

  requireKey(): Buffer {
    if (!this.#key) throw new ImVaultUnavailable();
    return this.#key;
  }

  seal(binding: string, value: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.requireKey(), nonce);
    cipher.setAAD(Buffer.from(binding));
    const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return `v1.${Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64url")}`;
  }

  open(binding: string, sealed: string): string {
    if (!sealed.startsWith("v1.")) throw new ImVaultUnavailable();
    const bytes = Buffer.from(sealed.slice(3), "base64url");
    if (bytes.length < 28) throw new ImVaultUnavailable();
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.requireKey(), bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(binding));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      throw new ImVaultUnavailable();
    }
  }
}

function channelBinding(row: Pick<AgentImChannelRow, "channelId" | "city" | "owner" | "bot" | "platform" | "hookId">): string {
  return JSON.stringify([row.channelId, row.city, row.owner, row.bot, row.platform, row.hookId]);
}

function parseRoutedBots(value: unknown): readonly string[] {
  if (typeof value !== "string") return [];
  try {
    const bots: unknown = JSON.parse(value);
    if (Array.isArray(bots) && bots.every((bot) => typeof bot === "string")) return bots;
  } catch {
    return [];
  }
  return [];
}

function rowToChannel(row: Record<string, unknown>, vault: ImVault): AgentImChannelRow {
  const scope = {
    channelId: String(row.channel_id),
    hookId: String(row.hook_id),
    city: String(row.city),
    owner: String(row.owner),
    bot: String(row.bot),
    platform: parsePlatform(row.platform),
  };
  const binding = channelBinding(scope);
  return {
    ...scope,
    inlineApproval: Number(row.inline_approval) === 1,
    notify: row.notify === "all" || row.notify === "reply" ? row.notify : "review",
    routedBots: parseRoutedBots(row.routed_bots),
    enabled: Number(row.enabled) !== 0,
    status: parseStatus(row.status),
    ...(typeof row.bot_token === "string" && row.bot_token !== "" ? { botToken: vault.open(`token:${binding}`, row.bot_token) } : {}),
    webhookSecret: vault.open(`hook:${binding}`, String(row.webhook_secret)),
    ...(typeof row.bot_user_id === "string" && row.bot_user_id !== "" ? { botUserId: row.bot_user_id } : {}),
    ...(typeof row.bot_username === "string" && row.bot_username !== "" ? { botUsername: row.bot_username } : {}),
    ...(typeof row.bot_display_name === "string" && row.bot_display_name !== "" ? { botDisplayName: row.bot_display_name } : {}),
    ...(typeof row.linked_account_label === "string" && row.linked_account_label !== ""
      ? { linkedAccountLabel: row.linked_account_label }
      : {}),
    ...(typeof row.target_chat_id === "string" && row.target_chat_id !== "" ? { targetChatId: row.target_chat_id } : {}),
    ...(typeof row.target_thread_id === "number" ? { targetThreadId: Math.trunc(row.target_thread_id) } : {}),
    ...(typeof row.chat_title === "string" && row.chat_title !== "" ? { chatTitle: row.chat_title } : {}),
    ...(typeof row.managed_suggested_username === "string" && row.managed_suggested_username !== ""
      ? { managedSuggestedUsername: row.managed_suggested_username }
      : {}),
    ...(typeof row.last_error === "string" && row.last_error !== "" ? { lastError: row.last_error } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToAllowedUser(row: Record<string, unknown>): AgentImAllowedUserRow {
  return {
    channelId: String(row.channel_id),
    platformUserId: String(row.platform_user_id),
    polDid: String(row.pol_did),
    ...(typeof row.account_label === "string" && row.account_label !== "" ? { accountLabel: row.account_label } : {}),
    createdAt: Number(row.created_at),
  };
}

function rowToClaim(row: Record<string, unknown>, vault: ImVault): AgentImClaimRow {
  return {
    claimHash: String(row.claim_hash),
    channelId: String(row.channel_id),
    claimCode: row.claim_code === "" ? "" : vault.open(`claim:${row.claim_hash}`, String(row.claim_code)),
    polDid: String(row.pol_did),
    expiresAt: Number(row.expires_at),
    ...(typeof row.used_at === "number" ? { usedAt: Math.trunc(row.used_at) } : {}),
    createdAt: Number(row.created_at),
  };
}

function rowToCallback(row: Record<string, unknown>): AgentImCallbackRow {
  return {
    token: String(row.token),
    channelId: String(row.channel_id),
    jobId: String(row.job_id),
    callId: String(row.call_id),
    chatId: String(row.chat_id),
    messageId: String(row.message_id),
    ...(typeof row.thread_id === "number" ? { threadId: Math.trunc(row.thread_id) } : {}),
    promptText: String(row.prompt_text),
    label: String(row.label),
    allow: Number(row.allow) !== 0,
    ...(typeof row.answer_json === "string" ? { answerJson: row.answer_json } : {}),
    ...(typeof row.settled_at === "number" ? { settledAt: Math.trunc(row.settled_at) } : {}),
    ...(typeof row.settled_summary === "string" ? { settledSummary: row.settled_summary } : {}),
    createdAt: Number(row.created_at),
  };
}

function rowToReceipt(row: Record<string, unknown>): AgentImReceiptRow {
  return {
    operationId: String(row.operation_id),
    channelId: String(row.channel_id),
    ...(typeof row.job_id === "string" && row.job_id !== "" ? { jobId: row.job_id } : {}),
    status: parseReceiptStatus(row.status),
    ...(typeof row.platform_message_id === "string" && row.platform_message_id !== ""
      ? { platformMessageId: row.platform_message_id }
      : {}),
    ...(typeof row.error === "string" && row.error !== "" ? { error: row.error } : {}),
    updatedAt: Number(row.updated_at),
  };
}

function rowToJobRoute(row: Record<string, unknown>): AgentImJobRouteRow {
  return {
    jobId: String(row.job_id),
    channelId: String(row.channel_id),
    chatId: String(row.chat_id),
    ...(typeof row.thread_id === "number" ? { threadId: Math.trunc(row.thread_id) } : {}),
    ...(typeof row.reply_to_message_id === "string" && row.reply_to_message_id !== "" ? { replyToMessageId: row.reply_to_message_id } : {}),
    updatedAt: Number(row.updated_at),
  };
}

export class ImStore {
  private readonly db: DatabaseSync;
  private readonly store: AgentStore;
  readonly #vault: ImVault;

  constructor(db: DatabaseSync, store: AgentStore) {
    this.db = db;
    this.store = store;
    this.#vault = new ImVault(store.root !== undefined);
  }

  assertVaultAvailable(): void {
    this.#vault.requireKey();
  }

  migratePersonalPrimaryBot(): void {
    if (!this.db.isOpen) return;
    const polRows = this.db.prepare("select * from agent_im_channels where owner != city and bot = 'pol'").all() as Record<
      string,
      unknown
    >[];
    const hasCollision = this.db.prepare(
      "select 1 from agent_im_channels where city = ? and owner = ? and bot = 'demos' and platform = ? limit 1",
    );
    const renameChannel = this.db.prepare(
      "update agent_im_channels set bot = 'demos', bot_token = ?, webhook_secret = ? where channel_id = ?",
    );
    for (const row of polRows) {
      const channelId = String(row.channel_id);
      const hookId = String(row.hook_id);
      const city = String(row.city);
      const owner = String(row.owner);
      const platform = parsePlatform(row.platform);
      if (hasCollision.get(city, owner, platform)) continue;
      const rawToken = typeof row.bot_token === "string" && row.bot_token !== "" ? row.bot_token : null;
      const rawSecret = String(row.webhook_secret ?? "");
      const needsVault = (rawToken !== null && rawToken.startsWith("v1.")) || rawSecret.startsWith("v1.");
      if (needsVault && !this.#vault.hasKey()) continue;
      const oldBinding = channelBinding({ channelId, city, owner, bot: "pol", platform, hookId });
      const newBinding = channelBinding({ channelId, city, owner, bot: "demos", platform, hookId });
      const nextToken =
        rawToken === null
          ? null
          : rawToken.startsWith("v1.")
            ? this.#vault.seal(`token:${newBinding}`, this.#vault.open(`token:${oldBinding}`, rawToken))
            : rawToken;
      const nextSecret = rawSecret.startsWith("v1.")
        ? this.#vault.seal(`hook:${newBinding}`, this.#vault.open(`hook:${oldBinding}`, rawSecret))
        : rawSecret;
      renameChannel.run(nextToken, nextSecret, channelId);
    }

    const routedRows = this.db.prepare("select channel_id, bot, routed_bots from agent_im_channels where owner != city").all() as Record<
      string,
      unknown
    >[];
    const updateRouted = this.db.prepare("update agent_im_channels set routed_bots = ? where channel_id = ?");
    for (const row of routedRows) {
      const routed = parseRoutedBots(row.routed_bots);
      if (!routed.includes("pol")) continue;
      const selfBot = String(row.bot);
      const next = [...new Set(routed.map((id) => (id === "pol" ? "demos" : id)))].filter((id) => id !== selfBot);
      const encoded = JSON.stringify(next);
      if (encoded !== String(row.routed_bots)) {
        updateRouted.run(encoded, String(row.channel_id));
      }
    }
  }

  getChannelById(channelId: string): AgentImChannelRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_im_channels where channel_id = ? limit 1").get(channelId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToChannel(row, this.#vault) : undefined;
  }

  getChannelByHookId(city: string, platform: AgentImPlatformId, hookId: string): AgentImChannelRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db
      .prepare("select * from agent_im_channels where city = ? and platform = ? and hook_id = ? limit 1")
      .get(city, platform, hookId) as Record<string, unknown> | undefined;
    return row ? rowToChannel(row, this.#vault) : undefined;
  }

  getChannel(city: string, owner: string, bot: string, platform: AgentImPlatformId): AgentImChannelRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db
      .prepare("select * from agent_im_channels where city = ? and owner = ? and bot = ? and platform = ? limit 1")
      .get(city, owner, bot, platform) as Record<string, unknown> | undefined;
    return row ? rowToChannel(row, this.#vault) : undefined;
  }

  hasBotIdentity(platform: AgentImPlatformId, botUserId: string): boolean {
    return !!this.db.prepare("select 1 from agent_im_channels where platform = ? and bot_user_id = ? limit 1").get(platform, botUserId);
  }

  listChannels(city: string, owner: string, bot?: string): readonly AgentImChannelRow[] {
    if (!this.db.isOpen) return [];
    const rows =
      bot !== undefined && bot.trim() !== ""
        ? (this.db
            .prepare("select * from agent_im_channels where city = ? and owner = ? and bot = ? order by updated_at desc, channel_id asc")
            .all(city, owner, bot.trim()) as Record<string, unknown>[])
        : (this.db
            .prepare("select * from agent_im_channels where city = ? and owner = ? order by updated_at desc, channel_id asc")
            .all(city, owner) as Record<string, unknown>[]);
    return rows.map((row) => rowToChannel(row, this.#vault));
  }

  listEnabledConnectedChannels(city: string, owner: string, bot: string): readonly AgentImChannelRow[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare(
        `select * from agent_im_channels
         where city = ? and owner = ? and enabled != 0 and status = 'connected'
           and (bot = ? or (city != owner and exists (select 1 from json_each(routed_bots) where value = ?)))
         order by (bot = ?) desc, updated_at desc, channel_id asc`,
      )
      .all(city, owner, bot, bot, bot) as Record<string, unknown>[];
    return rows.map((row) => rowToChannel(row, this.#vault));
  }

  findPendingManagedChannel(city: string, platform: AgentImPlatformId, username: string): AgentImChannelRow | undefined {
    if (!this.db.isOpen) return undefined;
    const lower = username.trim().replace(/^@+/, "").toLowerCase();
    if (!lower) return undefined;
    const row = this.db
      .prepare(
        `select * from agent_im_channels
         where city = ? and platform = ? and status = 'pending_claim'
           and lower(coalesce(managed_suggested_username, '')) = ?
         order by updated_at desc limit 1`,
      )
      .get(city, platform, lower) as Record<string, unknown> | undefined;
    return row ? rowToChannel(row, this.#vault) : undefined;
  }

  upsertChannel(input: UpsertImChannelInput): AgentImChannelRow {
    const binding = channelBinding(input);
    this.db
      .prepare(
        `insert into agent_im_channels (
          channel_id, hook_id, city, owner, bot, platform, enabled, status,
          bot_token, webhook_secret, bot_user_id, bot_username, bot_display_name,
          linked_account_label, target_chat_id, target_thread_id, chat_title,
          managed_suggested_username, last_error, created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(city, owner, bot, platform) do update set
          enabled = excluded.enabled,
          status = excluded.status,
          bot_token = excluded.bot_token,
          webhook_secret = excluded.webhook_secret,
          bot_user_id = excluded.bot_user_id,
          bot_username = excluded.bot_username,
          bot_display_name = excluded.bot_display_name,
          linked_account_label = excluded.linked_account_label,
          target_chat_id = excluded.target_chat_id,
          target_thread_id = excluded.target_thread_id,
          chat_title = excluded.chat_title,
          managed_suggested_username = excluded.managed_suggested_username,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.channelId,
        input.hookId,
        input.city,
        input.owner,
        input.bot,
        input.platform,
        input.enabled ? 1 : 0,
        input.status,
        input.botToken ? this.#vault.seal(`token:${binding}`, input.botToken) : null,
        this.#vault.seal(`hook:${binding}`, input.webhookSecret),
        input.botUserId ?? null,
        input.botUsername ?? null,
        input.botDisplayName ?? null,
        input.linkedAccountLabel ?? null,
        input.targetChatId ?? null,
        input.targetThreadId !== undefined && input.targetThreadId !== null ? Math.trunc(input.targetThreadId) : null,
        input.chatTitle ?? null,
        input.managedSuggestedUsername ?? null,
        input.lastError ?? null,
        Math.trunc(input.createdAt),
        Math.trunc(input.updatedAt),
      );
    const saved = this.getChannel(input.city, input.owner, input.bot, input.platform);
    if (!saved) throw new Error("Failed to save IM channel.");
    return saved;
  }

  updateChannel(channelId: string, patch: UpdateImChannelPatch): AgentImChannelRow | undefined {
    const current = this.getChannelById(channelId);
    if (!current) return undefined;
    const binding = channelBinding(current);
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
    const nextStatus = patch.status !== undefined ? patch.status : current.status;
    const nextToken = patch.botToken === null ? null : (patch.botToken ?? current.botToken ?? null);
    const nextSecret = patch.webhookSecret ?? current.webhookSecret;
    const nextUserId = patch.botUserId === null ? null : (patch.botUserId ?? current.botUserId ?? null);
    const nextUsername = patch.botUsername === null ? null : (patch.botUsername ?? current.botUsername ?? null);
    const nextDisplayName = patch.botDisplayName === null ? null : (patch.botDisplayName ?? current.botDisplayName ?? null);
    const nextLinked = patch.linkedAccountLabel === null ? null : (patch.linkedAccountLabel ?? current.linkedAccountLabel ?? null);
    const nextChatId = patch.targetChatId === null ? null : (patch.targetChatId ?? current.targetChatId ?? null);
    const nextThreadId =
      patch.targetThreadId === null
        ? null
        : patch.targetThreadId !== undefined
          ? Math.trunc(patch.targetThreadId)
          : (current.targetThreadId ?? null);
    const nextChatTitle = patch.chatTitle === null ? null : (patch.chatTitle ?? current.chatTitle ?? null);
    const nextManagedUsername =
      patch.managedSuggestedUsername === null ? null : (patch.managedSuggestedUsername ?? current.managedSuggestedUsername ?? null);
    const nextLastError = patch.lastError === null ? null : (patch.lastError ?? current.lastError ?? null);

    this.db
      .prepare(
        `update agent_im_channels set
          enabled = ?,
          inline_approval = ?,
          notify = ?,
          routed_bots = ?,
          status = ?,
          bot_token = ?,
          webhook_secret = ?,
          bot_user_id = ?,
          bot_username = ?,
          bot_display_name = ?,
          linked_account_label = ?,
          target_chat_id = ?,
          target_thread_id = ?,
          chat_title = ?,
          managed_suggested_username = ?,
          last_error = ?,
          updated_at = ?
         where channel_id = ?`,
      )
      .run(
        nextEnabled ? 1 : 0,
        (patch.inlineApproval ?? current.inlineApproval) ? 1 : 0,
        patch.notify ?? current.notify,
        JSON.stringify(patch.routedBots ?? current.routedBots),
        nextStatus,
        nextToken ? this.#vault.seal(`token:${binding}`, nextToken) : null,
        this.#vault.seal(`hook:${binding}`, nextSecret),
        nextUserId,
        nextUsername,
        nextDisplayName,
        nextLinked,
        nextChatId,
        nextThreadId,
        nextChatTitle,
        nextManagedUsername,
        nextLastError,
        Math.trunc(patch.updatedAt),
        channelId,
      );
    return this.getChannelById(channelId);
  }

  deleteChannelCascade(channelId: string): boolean {
    if (!this.db.isOpen) return false;
    return this.store.transaction(() => {
      this.db.prepare("delete from agent_im_allowed_users where channel_id = ?").run(channelId);
      this.db.prepare("delete from agent_im_claims where channel_id = ?").run(channelId);
      this.db.prepare("delete from agent_im_updates where channel_id = ?").run(channelId);
      this.db.prepare("delete from agent_im_callbacks where channel_id = ?").run(channelId);
      this.db.prepare("delete from agent_im_receipts where channel_id = ?").run(channelId);
      this.db.prepare("delete from agent_im_job_routes where channel_id = ?").run(channelId);
      const res = this.db.prepare("delete from agent_im_channels where channel_id = ?").run(channelId);
      return Number(res.changes ?? 0) > 0;
    });
  }

  clearAllowedUsers(channelId: string): void {
    if (!this.db.isOpen) return;
    this.db.prepare("delete from agent_im_allowed_users where channel_id = ?").run(channelId);
  }

  replaceAllowedUser(input: {
    readonly channelId: string;
    readonly platformUserId: string;
    readonly polDid: string;
    readonly accountLabel?: string;
    readonly now: number;
  }): void {
    this.store.transaction(() => {
      this.db.prepare("delete from agent_im_allowed_users where channel_id = ?").run(input.channelId);
      this.db
        .prepare(
          `insert into agent_im_allowed_users (channel_id, platform_user_id, pol_did, account_label, created_at)
           values (?, ?, ?, ?, ?)`,
        )
        .run(input.channelId, input.platformUserId, input.polDid, input.accountLabel ?? null, Math.trunc(input.now));
    });
  }

  upsertAllowedUser(input: {
    readonly channelId: string;
    readonly platformUserId: string;
    readonly polDid: string;
    readonly accountLabel?: string;
    readonly now: number;
  }): void {
    this.db
      .prepare(
        `insert into agent_im_allowed_users (channel_id, platform_user_id, pol_did, account_label, created_at)
         values (?, ?, ?, ?, ?)
         on conflict(channel_id, platform_user_id) do update set
           pol_did = excluded.pol_did,
           account_label = excluded.account_label`,
      )
      .run(input.channelId, input.platformUserId, input.polDid, input.accountLabel ?? null, Math.trunc(input.now));
  }

  getAllowedUser(channelId: string, platformUserId: string): AgentImAllowedUserRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db
      .prepare("select * from agent_im_allowed_users where channel_id = ? and platform_user_id = ? limit 1")
      .get(channelId, platformUserId) as Record<string, unknown> | undefined;
    return row ? rowToAllowedUser(row) : undefined;
  }

  createClaim(input: {
    readonly claimHash: string;
    readonly channelId: string;
    readonly claimCode: string;
    readonly polDid: string;
    readonly expiresAt: number;
    readonly now: number;
    readonly replaceActive?: boolean;
  }): AgentImClaimRow {
    return this.store.transaction(() => {
      if (input.replaceActive) {
        this.db.prepare("delete from agent_im_claims where channel_id = ? and used_at is null").run(input.channelId);
      }
      this.db
        .prepare(
          `insert or replace into agent_im_claims (
            claim_hash, channel_id, claim_code, pol_did, expires_at, used_at, created_at
          ) values (?, ?, ?, ?, ?, null, ?)`,
        )
        .run(
          input.claimHash,
          input.channelId,
          input.claimCode ? this.#vault.seal(`claim:${input.claimHash}`, input.claimCode) : "",
          input.polDid,
          Math.trunc(input.expiresAt),
          Math.trunc(input.now),
        );
      const saved = this.getClaimByHash(input.claimHash);
      if (!saved) throw new Error("Failed to save IM claim.");
      return saved;
    });
  }

  getClaimByHash(claimHash: string): AgentImClaimRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_im_claims where claim_hash = ? limit 1").get(claimHash) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToClaim(row, this.#vault) : undefined;
  }

  getActiveClaimForChannel(channelId: string, now: number): AgentImClaimRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db
      .prepare(
        `select * from agent_im_claims
         where channel_id = ? and used_at is null and expires_at > ?
         order by created_at desc limit 1`,
      )
      .get(channelId, Math.trunc(now)) as Record<string, unknown> | undefined;
    return row ? rowToClaim(row, this.#vault) : undefined;
  }

  markClaimUsed(claimHash: string, now: number): boolean {
    if (!this.db.isOpen) return false;
    const res = this.db
      .prepare("update agent_im_claims set used_at = ?, claim_code = '' where claim_hash = ? and used_at is null")
      .run(Math.trunc(now), claimHash);
    return Number(res.changes ?? 0) > 0;
  }

  markAllClaimsUsedForChannel(channelId: string, now: number): void {
    if (!this.db.isOpen) return;
    this.db
      .prepare("update agent_im_claims set used_at = ?, claim_code = '' where channel_id = ? and used_at is null")
      .run(Math.trunc(now), channelId);
  }

  recordUpdateOnce(channelId: string, updateId: string, now: number): boolean {
    if (!this.db.isOpen) return false;
    return this.store.transaction(() => {
      const res = this.db
        .prepare("insert or ignore into agent_im_updates (channel_id, update_id, received_at) values (?, ?, ?)")
        .run(channelId, updateId, Math.trunc(now));
      if (Number(res.changes ?? 0) === 0) return false;
      const cutoff = Math.trunc(now) - UPDATE_RETENTION_MS;
      this.db.prepare("delete from agent_im_updates where channel_id = ? and received_at < ?").run(channelId, cutoff);
      this.db
        .prepare(
          `delete from agent_im_updates
           where channel_id = ?
             and update_id not in (
               select update_id from agent_im_updates
               where channel_id = ?
               order by received_at desc, update_id desc
               limit ?
             )`,
        )
        .run(channelId, channelId, MAX_UPDATES_PER_CHANNEL);
      return true;
    });
  }

  saveCallbacks(
    rows: readonly {
      readonly token: string;
      readonly channelId: string;
      readonly jobId: string;
      readonly callId: string;
      readonly chatId: string;
      readonly messageId: string;
      readonly threadId?: number;
      readonly promptText: string;
      readonly label: string;
      readonly allow: boolean;
      readonly answerJson?: string;
      readonly settledAt?: number;
      readonly settledSummary?: string;
      readonly createdAt: number;
    }[],
  ): void {
    if (!this.db.isOpen || rows.length === 0) return;
    this.store.transaction(() => {
      const stmt = this.db.prepare(
        `insert or replace into agent_im_callbacks (
          token, channel_id, job_id, call_id, chat_id, message_id, thread_id,
          prompt_text, label, allow, answer_json, settled_at, settled_summary, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of rows) {
        stmt.run(
          r.token,
          r.channelId,
          r.jobId,
          r.callId,
          r.chatId,
          r.messageId,
          r.threadId !== undefined ? Math.trunc(r.threadId) : null,
          r.promptText,
          r.label,
          r.allow ? 1 : 0,
          r.answerJson ?? null,
          r.settledAt !== undefined ? Math.trunc(r.settledAt) : null,
          r.settledSummary ?? null,
          Math.trunc(r.createdAt),
        );
      }
    });
  }

  getCallback(token: string): AgentImCallbackRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_im_callbacks where token = ? limit 1").get(token) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToCallback(row) : undefined;
  }

  settleCallbacksAtomically(jobId: string, callId: string, summary: string, now: number): readonly SettledImCardTarget[] {
    if (!this.db.isOpen) return [];
    return this.store.transaction(() => {
      const existing = this.db.prepare("select * from agent_im_callbacks where job_id = ? and call_id = ?").all(jobId, callId) as Record<
        string,
        unknown
      >[];
      const unsettled = existing.map(rowToCallback).filter((row) => row.settledAt === undefined);
      if (unsettled.length === 0) return [];
      this.db
        .prepare(
          `update agent_im_callbacks
           set settled_at = ?, settled_summary = ?
           where job_id = ? and call_id = ? and settled_at is null`,
        )
        .run(Math.trunc(now), summary, jobId, callId);
      const uniqueTargets = new Map<string, SettledImCardTarget>();
      for (const row of unsettled) {
        const key = `${row.channelId}:${row.chatId}:${row.messageId}`;
        if (!uniqueTargets.has(key)) {
          uniqueTargets.set(key, {
            channelId: row.channelId,
            chatId: row.chatId,
            messageId: row.messageId,
            promptText: row.promptText,
          });
        }
      }
      return [...uniqueTargets.values()];
    });
  }

  getReceipt(operationId: string): AgentImReceiptRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_im_receipts where operation_id = ? limit 1").get(operationId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToReceipt(row) : undefined;
  }

  saveReceipt(input: {
    readonly operationId: string;
    readonly channelId: string;
    readonly jobId?: string;
    readonly status: ImReceiptStatus;
    readonly platformMessageId?: string;
    readonly error?: string;
    readonly updatedAt: number;
  }): void {
    if (!this.db.isOpen) return;
    this.db
      .prepare(
        `insert into agent_im_receipts (
          operation_id, channel_id, job_id, status, platform_message_id, error, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?)
        on conflict(operation_id) do update set
          status = excluded.status,
          platform_message_id = excluded.platform_message_id,
          error = excluded.error,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.operationId,
        input.channelId,
        input.jobId ?? null,
        input.status,
        input.platformMessageId ?? null,
        input.error ?? null,
        Math.trunc(input.updatedAt),
      );
  }

  setJobRoute(input: {
    readonly jobId: string;
    readonly channelId: string;
    readonly chatId: string;
    readonly threadId?: number;
    readonly replyToMessageId?: string;
    readonly updatedAt: number;
  }): void {
    if (!this.db.isOpen) return;
    this.db
      .prepare(
        `insert into agent_im_job_routes (
          job_id, channel_id, chat_id, thread_id, reply_to_message_id, updated_at
        ) values (?, ?, ?, ?, ?, ?)
        on conflict(job_id) do update set
          channel_id = excluded.channel_id,
          chat_id = excluded.chat_id,
          thread_id = excluded.thread_id,
          reply_to_message_id = excluded.reply_to_message_id,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.jobId,
        input.channelId,
        input.chatId,
        input.threadId !== undefined ? Math.trunc(input.threadId) : null,
        input.replyToMessageId ?? null,
        Math.trunc(input.updatedAt),
      );
  }

  clearJobRoute(jobId: string): void {
    if (this.db.isOpen) this.db.prepare("delete from agent_im_job_routes where job_id = ?").run(jobId);
  }

  getJobRoute(jobId: string): AgentImJobRouteRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_im_job_routes where job_id = ? limit 1").get(jobId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToJobRoute(row) : undefined;
  }

  getLatestJobRouteForChannel(channelId: string): AgentImJobRouteRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_im_job_routes where channel_id = ? order by updated_at desc limit 1").get(channelId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToJobRoute(row) : undefined;
  }
}
