import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TelegramRequest, TelegramTurn } from "@pol/contract/svc/telegram";
import { deliver, Storage as HostStorage, type Stat, type Storage, staticKeys } from "@pol/host";
import { isWho, KeyState, memoryQuota, type Who } from "@pol/svc-kit";
import {
  bodyCid,
  type Cid,
  createGenesis,
  nextAt,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { agentMeter } from "../src/agent.ts";
import {
  AgentStore,
  agentProvider,
  type CityRecordSigner,
  Config,
  chunkTelegramText,
  createBuiltinTools,
  ImConnectorService,
  isPublicHttpsUrl,
  normalizeTelegramThreadId,
  redactTelegramSecrets,
  TelegramBotClient,
  type TelegramInlineKeyboardMarkup,
  ToolRegistry,
} from "../src/index.ts";
import { createPiVm } from "../src/testing.ts";

interface RecordedTelegramCall {
  readonly token: string;
  readonly method: string;
  readonly body: Record<string, unknown>;
}

interface FakeTelegramServer {
  readonly calls: RecordedTelegramCall[];
  readonly webhooks: Map<string, { readonly url: string; readonly secretToken: string; readonly allowedUpdates: readonly string[] }>;
  readonly managedTokens: Map<number, string>;
  readonly botUsers: Map<string, { readonly id: number; readonly username: string; readonly first_name: string }>;
  nextMessageId: number;
  intercept?: (call: RecordedTelegramCall) => Response | undefined;
  readonly fetchImpl: typeof fetch;
}

function createFakeTelegramServer(): FakeTelegramServer {
  const calls: RecordedTelegramCall[] = [];
  const webhooks = new Map<string, { readonly url: string; readonly secretToken: string; readonly allowedUpdates: readonly string[] }>();
  const managedTokens = new Map<number, string>();
  const botUsers = new Map<string, { readonly id: number; readonly username: string; readonly first_name: string }>();

  const server: FakeTelegramServer = {
    calls,
    webhooks,
    managedTokens,
    botUsers,
    nextMessageId: 100,
    fetchImpl: async (input, init) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const match = /\/bot([^/]+)\/([A-Za-z0-9_]+)$/.exec(urlStr);
      if (!match?.[1] || !match[2]) {
        return new Response(JSON.stringify({ ok: false, error_code: 404, description: "Invalid endpoint" }), { status: 404 });
      }
      const token = match[1];
      const method = match[2];
      const body = typeof init?.body === "string" && init.body.trim() ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      const record: RecordedTelegramCall = { token, method, body };
      calls.push(record);
      if (server.intercept) {
        const overridden = server.intercept(record);
        if (overridden) return overridden;
      }

      if (method === "getMe") {
        const bot = botUsers.get(token) ?? { id: 900001, username: "alice_pol_bot", first_name: "Alice Bot" };
        return new Response(JSON.stringify({ ok: true, result: { ...bot, is_bot: true } }), { status: 200 });
      }
      if (method === "setWebhook") {
        webhooks.set(token, {
          url: String(body.url ?? ""),
          secretToken: String(body.secret_token ?? ""),
          allowedUpdates: Array.isArray(body.allowed_updates) ? body.allowed_updates.map(String) : [],
        });
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }
      if (method === "deleteWebhook") {
        webhooks.delete(token);
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }
      if (method === "sendMessage") {
        const messageId = server.nextMessageId++;
        return new Response(JSON.stringify({ ok: true, result: { message_id: messageId } }), { status: 200 });
      }
      if (method === "editMessageText") {
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }
      if (method === "answerCallbackQuery") {
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }
      if (method === "getManagedBotToken") {
        const userId = Number(body.user_id);
        const managed = managedTokens.get(userId);
        if (!managed) {
          return new Response(JSON.stringify({ ok: false, error_code: 404, description: "Managed bot not found" }), { status: 404 });
        }
        return new Response(JSON.stringify({ ok: true, result: managed }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false, error_code: 404, description: `Unknown method ${method}` }), { status: 404 });
    },
  };
  return server;
}

function postWebhook(
  im: { handleHttp(req: Request, rest?: string): Promise<Response> },
  webhookUrl: string,
  secretToken: string | undefined,
  payload: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secretToken !== undefined) headers["x-telegram-bot-api-secret-token"] = secretToken;
  return im.handleHttp(
    new Request(webhookUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    }),
  );
}

describe("Telegram IM connector, webhooks, bidirectional approvals, and safety guards", () => {
  const dirs: string[] = [];

  beforeEach(() => {
    vi.stubEnv("POL_AGENT_IM_VAULT_KEY", randomBytes(32).toString("hex"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function makeHarness(
    opts: {
      readonly citySite?: string | undefined;
      readonly useMockFetch?: boolean;
      readonly managedBotUsername?: string;
      readonly managerToken?: string;
    } = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), "pol-agent-tg-"));
    dirs.push(dir);
    let nowMs = 1_798_000_000_000;
    const now = () => nowMs;
    const storage = new HostStorage(dir, { now });

    const citySecret = randomSecretKey();
    const citySignerKey = secretKeySigner(citySecret);
    const rotSecret = randomRotationSecret("p256");
    const { did: CITY } = await createGenesis({
      rotation: rotationKey("p256", rotSecret),
      zuKeys: [citySignerKey.pub],
    });
    const ALICE = "did:zu:alice0000000000000000000";
    const RESIDENT = "did:zu:res000000000000000000000";
    const resolver = staticKeys({ [CITY]: [citySignerKey.pub] });

    const coordinators = new Set<string>([ALICE]);
    const publishedRecords: Array<{ readonly type: string; readonly key: string; readonly body: ValueMap | null }> = [];

    const writeCityRecord = async (type: string, key: string, body: ValueMap | null): Promise<{ stat: Stat; cid?: Cid }> => {
      publishedRecords.push({ type, key, body });
      const held = storage.existing(CITY)?.atPath(type, key) ?? [];
      const { current } = resolvePath(held, storage.lookup);
      const prev = sortPrev(current.map((r) => r.cid));
      const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
      const bodyRef = body === null ? null : bodyCid(body);
      const signed = await signRecord(
        {
          by: CITY,
          to: CITY,
          type,
          key,
          at: nextAt(
            nowMs,
            current.map((r) => r.header.at),
            Number.isFinite(last) ? last : undefined,
          ),
          ...(prev.length > 0 ? { prev } : {}),
          body: bodyRef,
        },
        citySignerKey,
      );
      const cid = recordCid(signed);
      const res = await deliver(
        { storage, keys: resolver },
        {
          recs: [signed],
          blocks: bodyRef && body ? { [bodyRef.toString()]: body } : {},
        },
      );
      const stat = res[cid.toString()] ?? "bad";
      return stat === "ok" ? { stat, cid } : { stat };
    };

    const citySigner: CityRecordSigner = {
      putRecord: (type, key, body) => writeCityRecord(type, key, body),
      remove: (type, key) => writeCityRecord(type, key, null),
    };

    const isFn = (asker: string | undefined, who: Who): boolean =>
      isWho(
        {
          cities: {
            city: () => CITY,
            state: () => ({
              residents: new Set([ALICE, RESIDENT]),
              roles: new Map([...coordinators].map((did) => [did, new Set<"coordinator">(["coordinator"])])),
              left: new Map(),
              waiting: new Map(),
              proposals: [],
              claims: new Map(),
              seatDids: new Map(),
              openSeats: new Map(),
            }),
          },
        },
        CITY,
        asker,
        who,
      );

    const vm = createPiVm(join(dir, "vms"));
    const sandbox = vm.sandbox();
    const store = await AgentStore.open(join(dir, "agent.sqlite"));
    const cfg = Config({
      ...(opts.managedBotUsername ? { telegramManagerBotUsername: opts.managedBotUsername } : {}),
    });

    const tools = new ToolRegistry(
      createBuiltinTools({
        storage: storage as Storage,
        store,
        getSandbox: () => sandbox,
        sandboxTimeoutMs: cfg.sandboxTimeoutMs,
        listServices: () => [],
        is: isFn,
        citySigner,
        now,
      }),
    );

    const scriptedReplies: Array<(req: { messages: readonly { role: string; content: string }[] }) => { text: string; calls?: unknown[] }> =
      [];
    const modelTurns: string[] = [];

    const keys = new KeyState("sk-test");
    const { meter } = memoryQuota(now).register(agentMeter(cfg));
    const tg = createFakeTelegramServer();
    const citySite = "citySite" in opts ? opts.citySite : "https://city.example.test";
    const useMockFetch = opts.useMockFetch !== false;

    const { provider, runner, gate, im } = agentProvider({
      config: cfg,
      city: CITY,
      store,
      storage,
      tools,
      keys,
      meter,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      getCitySite: () => citySite,
      ...(useMockFetch ? { imFetch: tg.fetchImpl } : {}),
      ...(opts.managerToken !== undefined ? { getTelegramManagerToken: () => opts.managerToken } : {}),
      citySigner,
      is: isFn,
      now,
      completer: {
        provider: "DeepSeek",
        model: "deepseek-test",
        async chat(req) {
          const userMsg = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
          modelTurns.push(userMsg);
          const next = scriptedReplies.shift();
          if (next) {
            const out = next(req);
            return { text: out.text, ...(out.calls ? { calls: out.calls } : {}), model: "deepseek-test", tokens: 20, cut: false };
          }
          return { text: `Echo: ${userMsg}`, model: "deepseek-test", tokens: 10, cut: false };
        },
      },
    });
    vm.attach(gate);

    return {
      CITY,
      ALICE,
      RESIDENT,
      coordinators,
      storage,
      store,
      provider,
      runner,
      im,
      tg,
      scriptedReplies,
      modelTurns,
      publishedRecords,
      advanceMs: (ms: number) => {
        nowMs += ms;
      },
      dispose: async () => {
        runner.dispose();
        await Promise.allSettled([runner.drain(), im.drain()]);
        await store.close();
        storage.close();
      },
    };
  }

  function required<T>(value: T | undefined): T {
    if (value === undefined) throw new Error("Expected a Telegram fixture.");
    return value;
  }

  function startClaim(claimUrl: string | undefined): string {
    return `/start ${new URL(required(claimUrl)).searchParams.get("start")}`;
  }

  type Harness = Awaited<ReturnType<typeof makeHarness>>;

  async function guide(h: Harness, input: TelegramRequest, asker = h.ALICE): Promise<TelegramTurn> {
    return (await h.provider.call("im-guide", input, { asker, to: h.CITY })) as TelegramTurn;
  }

  async function pair(h: Harness) {
    const token = "123456:TEST_OWNER_APPROVAL_TOKEN";
    const { channel } = await h.im.connectChannel(h.ALICE, { platform: "telegram", bot: "muse", token });
    const hook = required(h.tg.webhooks.get(token));
    await postWebhook(h.im, hook.url, hook.secretToken, {
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 55501, type: "private" },
        from: { id: 55501, is_bot: false, first_name: "Alice", username: "verified" },
        text: startClaim(channel.claimUrl),
      },
    });
    return { asker: h.ALICE, to: h.CITY };
  }

  test("guide offers personal mode, secret input and new username candidates without calling Telegram or the model", async () => {
    const h = await makeHarness();
    const bot = "pol";
    try {
      await expect(guide(h, { bot, text: "Connect Telegram" })).resolves.toMatchObject({ step: "mode", bot });
      await expect(guide(h, { bot, step: "mode", text: "Existing bot" })).resolves.toMatchObject({ step: "token", card: "secret_input" });
      const create = await guide(h, { bot, step: "mode", text: "Create a new bot", handle: "reader" });
      expect(create).toMatchObject({ step: "create", card: "tg_claim", username: "zcm_reader_bot" });
      const retry = await guide(h, { bot, text: "taken", handle: "reader", username: required(create.username) });
      expect(retry.username).toBeTruthy();
      expect(retry.candidates).not.toContain(create.username);
      await expect(guide(h, { bot, text: "123456:TEST_SECRET_NEVER_SEND" })).rejects.toThrow();
      await expect(guide(h, { bot, text: "Connect Telegram" }, h.RESIDENT)).rejects.toThrow();
      expect(h.tg.calls).toHaveLength(0);
      expect(h.modelTurns).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });

  test("one Telegram identity cannot replace another assistant’s webhook", async () => {
    const h = await makeHarness();
    try {
      await pair(h);
      const writes = () => h.tg.calls.filter((call) => call.method === "setWebhook").length;
      const count = writes();
      await expect(
        h.im.connectChannel(h.ALICE, { bot: "notes", platform: "telegram", token: "123456:TEST_OWNER_APPROVAL_TOKEN" }),
      ).rejects.toThrow();
      expect(writes()).toBe(count);
      expect(h.im.listChannels(h.ALICE, {}).channels.map((c) => c.bot)).toEqual(["muse"]);
    } finally {
      await h.dispose();
    }
  });

  test("send cards need the matching owner and ticket, support one reviewed edit and reject replay", async () => {
    const h = await makeHarness();
    try {
      const ctx = await pair(h);
      const bot = "muse";
      const sends = () => h.tg.calls.filter((call) => call.method === "sendMessage");
      const count = sends().length;
      const turn = await guide(h, { bot, text: "Send Telegram: Hello" });
      expect(turn).toMatchObject({ bot, step: "send", card: "form", message: "Hello", recipient: "@verified" });
      expect(sends()).toHaveLength(count);
      const input = { bot, step: turn.step, ticket: required(turn.ticket), message: "Edited greeting" };
      h.coordinators.add(h.RESIDENT);
      await expect(h.provider.call("im-confirm", input, { ...ctx, asker: h.RESIDENT })).rejects.toThrow();
      await expect(h.provider.call("im-confirm", { ...input, step: "disconnect" }, ctx)).rejects.toThrow();
      await expect(h.provider.call("im-confirm", { ...input, bot: "other" }, ctx)).rejects.toThrow();
      expect(sends()).toHaveLength(count);
      await expect(h.provider.call("im-confirm", input, ctx)).resolves.toEqual({ status: "confirmed" });
      await expect(h.provider.call("im-confirm", input, ctx)).rejects.toThrow();
      expect(sends()).toHaveLength(count + 1);
      expect(sends().at(-1)?.body).toMatchObject({ text: "Edited greeting", chat_id: "55501" });
      expect(h.modelTurns).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });

  test("expired, cancelled and stale send cards cannot deliver a message", async () => {
    const h = await makeHarness();
    try {
      const ctx = await pair(h);
      const bot = "muse";
      const request = { bot, text: "Send Telegram: Hello" };
      const send = (turn: TelegramTurn) =>
        h.provider.call(
          "im-confirm",
          {
            bot,
            ticket: required(turn.ticket),
            step: turn.step,
            message: "Sensitive note",
          },
          ctx,
        );
      const expired = await guide(h, request);
      h.advanceMs(600_001);
      await expect(send(expired)).rejects.toThrow();
      const cancelled = await guide(h, request);
      await expect(guide(h, { bot, text: "Cancel" })).resolves.toMatchObject({ step: "cancel" });
      await expect(send(cancelled)).rejects.toThrow();
      const stale = await guide(h, request);
      await h.provider.call("im-toggle", { platform: "telegram", bot, enabled: false }, ctx);
      await expect(send(stale)).rejects.toThrow();
      expect(h.tg.calls.some((call) => call.body.text === "Sensitive note")).toBe(false);
    } finally {
      await h.dispose();
    }
  });

  test("preference cards show a proposal, reject unrelated bot IDs, and persist only the confirmed selection", async () => {
    const h = await makeHarness();
    try {
      const ctx = await pair(h);
      const bot = "muse";
      const input = { bot, text: "Only replies, disable approvals, include Notes", bots: [{ id: "notes", name: "Notes" }] };
      const prefs = { notify: "reply", inlineApproval: false, routedBots: ["notes"] };
      const previous = () => h.im.listChannels(h.ALICE, { bot }).channels[0];
      const turn = await guide(h, input);
      expect(turn).toMatchObject({
        ...prefs,
        bot,
        card: "form",
        step: "edit",
        fields: ["routedBots", "notify", "inlineApproval"],
        targets: expect.arrayContaining(["notes"]),
      });
      expect(previous()).toMatchObject({ notify: "review", inlineApproval: true, routedBots: [] });
      await expect(
        h.provider.call(
          "im-confirm",
          {
            bot,
            step: turn.step,
            ticket: required(turn.ticket),
            ...prefs,
            routedBots: ["unknown"],
          },
          ctx,
        ),
      ).rejects.toThrow();
      expect(previous()).toMatchObject({ notify: "review", inlineApproval: true, routedBots: [] });
      const retry = await guide(h, input);
      const confirm = { bot, step: retry.step, ticket: required(retry.ticket), ...prefs };
      await expect(h.provider.call("im-confirm", confirm, ctx)).resolves.toEqual({ status: "saved" });
      expect(previous()).toMatchObject(prefs);
      await expect(h.provider.call("im-confirm", confirm, ctx)).rejects.toThrow();
      expect(h.modelTurns).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });

  test.each([undefined, "not-a-key"])("missing or invalid vault key fails before network access (%s)", async (key) => {
    vi.stubEnv("POL_AGENT_IM_VAULT_KEY", key);
    const h = await makeHarness();
    try {
      await expect(h.im.connectChannel(h.ALICE, { platform: "telegram", bot: "muse", token: "123456:TEST_TOKEN" })).rejects.toThrow(
        "Messaging credentials are unavailable.",
      );
      expect(h.tg.calls).toHaveLength(0);
      expect(h.store.im.listChannels(h.CITY, h.ALICE)).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });

  test("the database stores encrypted credentials, protects field bindings and restores preferences across restarts", async () => {
    const h = await makeHarness();
    const token = "123456:TEST_BOT_TOKEN";
    const path = join(required(h.store.root), "agent.sqlite");
    const db = new DatabaseSync(path);
    try {
      const { channel } = await h.im.connectChannel(h.ALICE, { platform: "telegram", bot: "muse", token });
      const claim = required(required(channel.claimUrl).split("claim_")[1]);
      const secret = required(h.tg.webhooks.get(token)).secretToken;
      const saved = required(h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram"));
      const verify = () => {
        const raw = JSON.stringify([
          db.prepare("select * from agent_im_channels").all(),
          db.prepare("select * from agent_im_claims").all(),
        ]);
        for (const value of [token, claim, secret]) expect(raw).not.toContain(value);
      };
      verify();
      expect(channel).toMatchObject({ inlineApproval: true, notify: "review", routedBots: [] });
      const prefs = { inlineApproval: false, notify: "reply", routedBots: ["notes"] } as const;
      h.store.im.updateChannel(saved.channelId, { ...prefs, updatedAt: saved.updatedAt + 1 });
      verify();
      expect(h.im.listChannels(h.ALICE, { bot: "muse" }).channels[0]).toMatchObject(prefs);
      const restored = await AgentStore.open(path);
      try {
        expect(restored.im.getChannelById(saved.channelId)).toMatchObject({ ...prefs, botToken: token, webhookSecret: secret });
        expect(restored.im.getActiveClaimForChannel(saved.channelId, saved.createdAt)?.claimCode).toBe(claim);
      } finally {
        await restored.close();
      }
      vi.stubEnv("POL_AGENT_IM_VAULT_KEY", randomBytes(32).toString("hex"));
      const wrong = await AgentStore.open(path);
      try {
        expect(() => wrong.im.getChannelById(saved.channelId)).toThrow("Messaging credentials are unavailable.");
      } finally {
        await wrong.close();
      }
      db.exec("update agent_im_channels set webhook_secret = bot_token");
      expect(() => h.store.im.getChannelById(saved.channelId)).toThrow("Messaging credentials are unavailable.");
    } finally {
      db.close();
      await h.dispose();
    }
  });

  test("personal claims and messages require a private chat and an active coordinator, and credentials never enter a turn", async () => {
    const h = await makeHarness();
    const token = "123456:TEST_PRIVATE_TOKEN";
    try {
      const { channel } = await h.im.connectChannel(h.ALICE, { platform: "telegram", bot: "muse", token });
      const hook = required(h.tg.webhooks.get(token));
      const start = startClaim(channel.claimUrl);
      const send = (updateId: number, text: string, group = false) =>
        postWebhook(h.im, hook.url, hook.secretToken, {
          update_id: updateId,
          message: {
            message_id: updateId,
            chat: group ? { id: -100777, type: "supergroup" } : { id: 55501, type: "private" },
            from: { id: 55501, is_bot: false, first_name: "Alice" },
            text,
          },
        });
      const current = () => h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram");
      await send(1, start, true);
      expect(current()?.status).toBe("pending_claim");
      h.coordinators.delete(h.ALICE);
      await send(2, start);
      expect(current()?.status).toBe("pending_claim");
      h.coordinators.add(h.ALICE);
      await send(3, start);
      expect(current()?.status).toBe("connected");
      await send(4, "group data", true);
      await send(5, "my bot 123456:ANOTHER_TOKEN-");
      await send(6, hook.secretToken);
      h.coordinators.delete(h.ALICE);
      await send(7, "revoked");
      await h.runner.drain();
      await h.im.drain();
      expect(h.modelTurns).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });

  test("additional personal bots obey review, reply and inline approval preferences", async () => {
    const h = await makeHarness();
    const token = "123456:TEST_ROUTING_TOKEN";
    try {
      const { channel } = await h.im.connectChannel(h.ALICE, { platform: "telegram", bot: "muse", token });
      const hook = required(h.tg.webhooks.get(token));
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: 55501, type: "private" },
          from: { id: 55501, is_bot: false, first_name: "Alice" },
          text: startClaim(channel.claimUrl),
        },
      });
      const saved = required(h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram"));
      const prefs = (notify: "review" | "all" | "reply") =>
        h.store.im.updateChannel(saved.channelId, { notify, inlineApproval: false, routedBots: ["notes"], updatedAt: saved.updatedAt + 1 });
      const sends = () => h.tg.calls.filter((c) => c.method === "sendMessage");
      const count = sends().length;
      prefs("review");
      const started = await h.runner.startChat(h.ALICE, { bot: "notes", continueBot: true, role: "general", ask: "Routine task" });
      await h.runner.drain();
      await h.im.drain();
      expect(sends()).toHaveLength(count);
      const job = required(h.store.getJob(started.job));
      const pending = { callId: "review-note", tool: "ask_owner", input: "{}" };
      h.im.onApprovalParked(job, pending);
      await h.im.drain();
      expect(sends()).toHaveLength(count + 1);
      const markup = JSON.stringify(sends().at(-1)?.body.reply_markup);
      expect(markup).toContain("Open in Pol");
      expect(markup).not.toContain("callback_data");
      prefs("reply");
      h.im.onApprovalParked(job, { ...pending, callId: "review-other" });
      await h.im.drain();
      expect(sends()).toHaveLength(count + 1);
      prefs("all");
      h.im.onTurnFinished({ ...job, owner: h.RESIDENT }, { state: "done", text: "Wrong owner" });
      await h.im.drain();
      expect(sends()).toHaveLength(count + 1);
      h.im.onTurnFinished(job, { state: "done", text: "Routine update" });
      await h.im.drain();
      expect(sends()).toHaveLength(count + 2);
      h.coordinators.delete(h.ALICE);
      h.im.onApprovalParked(job, { ...pending, callId: "review-revoked" });
      await h.im.drain();
      expect(sends()).toHaveLength(count + 2);
    } finally {
      await h.dispose();
    }
  });

  test("1. blocks live Telegram connections on localhost or unset city site before touching network", async () => {
    expect(isPublicHttpsUrl("http://127.0.0.1:4311")).toBeUndefined();
    expect(isPublicHttpsUrl("https://127.0.0.1:4311")).toBeUndefined();
    expect(isPublicHttpsUrl("https://localhost:4311")).toBeUndefined();
    expect(isPublicHttpsUrl("https://[::1]:4311")).toBeUndefined();
    expect(isPublicHttpsUrl("https://city.example.test/")).toBe("https://city.example.test");

    for (const site of ["http://127.0.0.1:4311", undefined] as const) {
      const h = await makeHarness({ citySite: site, useMockFetch: false });
      try {
        await expect(
          h.provider.call(
            "im-connect",
            { platform: "telegram", bot: "muse", token: "123456:SECRET_LOCAL_TOKEN" },
            { asker: h.ALICE, to: h.CITY },
          ),
        ).rejects.toThrow("Telegram requires a public HTTPS city URL.");

        const client = new TelegramBotClient("123456:SECRET_LOCAL_TOKEN", {
          getCitySite: () => site,
        });
        await expect(client.getMe()).rejects.toThrow("Telegram requires a public HTTPS city URL.");
      } finally {
        await h.dispose();
      }
    }
  });

  test("2 & 3. BotFather token connect vaults secrets, verifies webhook secret, locks Only me on /start claim, and rejects strangers", async () => {
    const h = await makeHarness();
    const token = "123456:SECRET_BOT_TOKEN_ALPHA";
    h.tg.botUsers.set(token, { id: 888101, username: "alice_muse_bot", first_name: "Alice Muse" });

    try {
      const connected = (await h.provider.call(
        "im-connect",
        { platform: "telegram", bot: "muse", token },
        { asker: h.ALICE, to: h.CITY },
      )) as { channel: Record<string, unknown> };

      expect(connected.channel.status).toBe("pending_claim");
      expect(connected.channel.botUsername).toBe("alice_muse_bot");
      expect(typeof connected.channel.claimUrl).toBe("string");
      expect(String(connected.channel.claimUrl)).toMatch(/^https:\/\/t\.me\/alice_muse_bot\?start=claim_[A-Za-z0-9_-]+$/);
      expect(JSON.stringify(connected)).not.toContain(token);
      expect(JSON.stringify(connected)).not.toContain("webhookSecret");

      const listed = await h.provider.call("im-list", { bot: "muse" }, { asker: h.ALICE, to: h.CITY });
      expect(JSON.stringify(listed)).not.toContain(token);
      expect(JSON.stringify(listed)).not.toContain("webhookSecret");

      const hook = h.tg.webhooks.get(token);
      expect(hook).toBeDefined();
      expect(required(hook).url).toMatch(/^https:\/\/city\.example\.test\/\.well-known\/pol-agent-im\/telegram\/[0-9a-f]{32}$/);
      expect(required(hook).secretToken.length).toBe(64);

      const badSecretRes = await postWebhook(h.im, required(hook).url, "wrong-secret", { update_id: 1 });
      expect(badSecretRes.status).toBe(401);

      const claimCode = /start=claim_([A-Za-z0-9_-]+)$/.exec(String(connected.channel.claimUrl))?.[1];
      expect(claimCode).toBeTruthy();

      const claimRes = await postWebhook(h.im, required(hook).url, required(hook).secretToken, {
        update_id: 10,
        message: {
          message_id: 1,
          chat: { id: 55501, type: "private" },
          from: { id: 55501, is_bot: false, first_name: "Alice", username: "alice" },
          text: `/start claim_${claimCode}`,
        },
      });
      expect(claimRes.status).toBe(200);

      const afterClaim = (await h.provider.call("im-list", { bot: "muse" }, { asker: h.ALICE, to: h.CITY })) as {
        channels: Array<Record<string, unknown>>;
      };
      expect(afterClaim.channels).toHaveLength(1);
      expect(afterClaim.channels[0]?.status).toBe("connected");
      expect(afterClaim.channels[0]?.linkedAccountLabel).toBe("@alice");
      expect(afterClaim.channels[0]?.claimUrl).toBeUndefined();

      const strangerRes = await postWebhook(h.im, required(hook).url, required(hook).secretToken, {
        update_id: 11,
        message: {
          message_id: 2,
          chat: { id: 99999, type: "private" },
          from: { id: 99999, is_bot: false, first_name: "Eve", username: "eve" },
          text: "Run a task for me",
        },
      });
      expect(strangerRes.status).toBe(200);
      await h.runner.drain();
      await h.im.drain();
      expect(h.modelTurns).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });

  test("managed names must be valid and unique among pending requests", async () => {
    const h = await makeHarness({ managedBotUsername: "PolManagerBot", managerToken: "777000:TEST_MANAGER_TOKEN" });
    try {
      const input = { platform: "telegram", bot: "muse", mode: "managed", username: "notes_helper_bot" };
      await expect(h.im.connectChannel(h.ALICE, { ...input, username: "not-valid" })).rejects.toThrow(
        "Enter a valid Telegram bot username.",
      );
      await expect(h.im.connectChannel(h.ALICE, { ...input, botLabel: "a".repeat(65) })).rejects.toThrow(
        "Use a bot name of up to 64 characters.",
      );
      expect(h.tg.calls).toHaveLength(0);
      const { channel } = await h.im.connectChannel(h.ALICE, input);
      expect(channel.managedCreateUrl).toContain("/notes_helper_bot?");
      await expect(h.im.connectChannel(h.ALICE, { ...input, bot: "notes", username: "NOTES_HELPER_BOT" })).rejects.toThrow(
        "Choose another Telegram bot username.",
      );
    } finally {
      await h.dispose();
    }
  });

  test("4. Managed Bot provisioning requires a separate secret claim in a private chat", async () => {
    const managerToken = "777000:MANAGER_TOKEN_XYZ";
    const childToken = "777001:CHILD_MANAGED_TOKEN";
    const h = await makeHarness({
      managedBotUsername: "PolManagerBot",
      managerToken,
    });
    h.tg.managedTokens.set(777001, childToken);

    try {
      const preList = (await h.provider.call("im-list", {}, { asker: h.ALICE, to: h.CITY })) as {
        managedTelegramBotUsername?: string;
      };
      expect(preList.managedTelegramBotUsername).toBe("PolManagerBot");

      const started = (await h.provider.call(
        "im-connect",
        { platform: "telegram", bot: "muse", mode: "managed", botLabel: "Muse Helper" },
        { asker: h.ALICE, to: h.CITY },
      )) as { channel: Record<string, unknown> };

      expect(started.channel.status).toBe("pending_claim");
      const createUrl = String(started.channel.managedCreateUrl ?? "");
      expect(createUrl).toMatch(/^https:\/\/t\.me\/newbot\/PolManagerBot\/pol_muse_[0-9a-f]{6}_bot\?name=Muse%20Helper$/);
      const suggested = /\/PolManagerBot\/([^?]+)\?/.exec(createUrl)?.[1];
      expect(suggested).toBeTruthy();

      const managerHook = h.tg.webhooks.get(managerToken);
      expect(managerHook).toBeDefined();
      expect(required(managerHook).url).toBe("https://city.example.test/.well-known/pol-agent-im/telegram-manager");

      const badRes = await postWebhook(h.im, required(managerHook).url, "bad-manager-secret", { update_id: 1 });
      expect(badRes.status).toBe(401);

      const okRes = await postWebhook(h.im, required(managerHook).url, required(managerHook).secretToken, {
        update_id: 2,
        managed_bot: {
          user: { id: 44401, is_bot: false, first_name: "Alice", username: "alice" },
          bot: { id: 777001, is_bot: true, first_name: "Muse Helper", username: required(suggested).toUpperCase() },
        },
      });
      expect(okRes.status).toBe(200);

      expect(h.tg.calls.some((c) => c.token === managerToken && c.method === "getManagedBotToken")).toBe(true);
      const childHook = required(h.tg.webhooks.get(childToken));
      expect(childHook).toBeDefined();
      expect(childHook.url).toMatch(/^https:\/\/city\.example\.test\/\.well-known\/pol-agent-im\/telegram\/[0-9a-f]{32}$/);

      const pending = required(h.im.listChannels(h.ALICE, { bot: "muse" }).channels[0]);
      expect(pending.status).toBe("pending_claim");
      expect(pending.managedCreateUrl).toBeUndefined();
      expect(pending.linkedAccountLabel).toBeUndefined();
      expect(h.tg.calls.some((call) => call.method === "sendMessage")).toBe(false);
      await postWebhook(h.im, childHook.url, childHook.secretToken, {
        update_id: 3,
        message: {
          message_id: 3,
          chat: { id: 44402, type: "private" },
          from: { id: 44402, is_bot: false, first_name: "Alice", username: "verified" },
          text: startClaim(pending.claimUrl),
        },
      });
      const after = (await h.provider.call("im-list", { bot: "muse" }, { asker: h.ALICE, to: h.CITY })) as {
        channels: Array<Record<string, unknown>>;
      };
      expect(after.channels[0]?.status).toBe("connected");
      expect(after.channels[0]?.linkedAccountLabel).toBe("@verified");
      await expect(h.im.connectChannel(h.ALICE, { platform: "telegram", bot: "muse", mode: "managed" })).rejects.toThrow(
        "Disconnect the current Telegram bot first.",
      );
      expect(JSON.stringify(after)).not.toContain(childToken);
      expect(JSON.stringify(after)).not.toContain(managerToken);
    } finally {
      await h.dispose();
    }
  });

  test("5. inbound DM runs Home Session roundtrip, deduplicates update_id, continues session, and normalizes threads", async () => {
    expect(normalizeTelegramThreadId("private", 1)).toBeUndefined();
    expect(normalizeTelegramThreadId("private", 42)).toBeUndefined();
    expect(normalizeTelegramThreadId("supergroup", 1)).toBeUndefined();
    expect(normalizeTelegramThreadId("supergroup", 42)).toBe(42);
    expect(chunkTelegramText("A".repeat(4500), 4000)).toHaveLength(2);

    const h = await makeHarness();
    const token = "123456:SECRET_ROUNDTRIP_TOKEN";
    h.tg.botUsers.set(token, { id: 888201, username: "muse_roundtrip_bot", first_name: "Muse" });

    try {
      const conn = (await h.provider.call("im-connect", { platform: "telegram", bot: "muse", token }, { asker: h.ALICE, to: h.CITY })) as {
        channel: { claimUrl: string };
      };
      const hook = required(h.tg.webhooks.get(token));
      const claimCode = required(/start=claim_([A-Za-z0-9_-]+)$/.exec(conn.channel.claimUrl)?.[1]);
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 10,
          chat: { id: 55502, type: "private" },
          from: { id: 55502, is_bot: false, first_name: "Alice", username: "alice" },
          text: `/start claim_${claimCode}`,
        },
      });

      h.scriptedReplies.push(
        () => ({ text: "First reply from Pol." }),
        () => ({ text: "Second reply on same Home Session." }),
      );

      const dmPayload = {
        update_id: 20,
        message: {
          message_id: 11,
          chat: { id: 55502, type: "private" },
          from: { id: 55502, is_bot: false, first_name: "Alice", username: "alice" },
          text: "Summarize today",
        },
      };
      await postWebhook(h.im, hook.url, hook.secretToken, dmPayload);
      await postWebhook(h.im, hook.url, hook.secretToken, dmPayload);
      await h.runner.drain();
      await h.im.drain();

      expect(h.modelTurns).toHaveLength(1);
      const sentTexts = h.tg.calls.filter((c) => c.method === "sendMessage").map((c) => String(c.body.text ?? ""));
      expect(sentTexts).toContain("First reply from Pol.");

      const firstHomeJobId = h.store.getBotHead(h.CITY, h.ALICE, "muse")?.homeJobId;
      expect(firstHomeJobId).toBeTruthy();

      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 21,
        message: {
          message_id: 12,
          chat: { id: 55502, type: "private" },
          from: { id: 55502, is_bot: false, first_name: "Alice", username: "alice" },
          text: "Follow up question",
        },
      });
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 22,
        message: {
          message_id: 13,
          chat: { id: 55502, type: "private" },
          from: { id: 888201, is_bot: true, first_name: "Muse" },
          text: "Bot echo ignored",
        },
      });
      await h.runner.drain();
      await h.im.drain();

      expect(h.modelTurns).toHaveLength(2);
      expect(h.store.getBotHead(h.CITY, h.ALICE, "muse")?.homeJobId).toBe(firstHomeJobId);
      const sentTextsAfter = h.tg.calls.filter((c) => c.method === "sendMessage").map((c) => String(c.body.text ?? ""));
      expect(sentTextsAfter).toContain("Second reply on same Home Session.");
    } finally {
      await h.dispose();
    }
  });

  test("6. ask_owner inline keyboard settles PolApprovalSignal via Telegram tap and answers free-text replies", async () => {
    const h = await makeHarness();
    const token = "123456:SECRET_APPROVAL_TOKEN";
    h.tg.botUsers.set(token, { id: 888301, username: "muse_approve_bot", first_name: "Muse" });

    try {
      const conn = (await h.provider.call("im-connect", { platform: "telegram", bot: "muse", token }, { asker: h.ALICE, to: h.CITY })) as {
        channel: { claimUrl: string };
      };
      const hook = required(h.tg.webhooks.get(token));
      const claimCode = required(/start=claim_([A-Za-z0-9_-]+)$/.exec(conn.channel.claimUrl)?.[1]);
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: 55503, type: "private" },
          from: { id: 55503, is_bot: false, first_name: "Alice", username: "alice" },
          text: `/start claim_${claimCode}`,
        },
      });

      h.scriptedReplies.push(
        () => ({
          text: "",
          calls: [
            {
              id: "ask-pdf-choice",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({
                  prompt: "Two PDFs matched. Which file should I summarize?",
                  options: ["Q1-Report-Final.pdf", "Q2-Report-Draft.pdf"],
                }),
              },
            },
          ],
        }),
        (req) => {
          const toolText = req.messages
            .filter((m) => m.role === "tool")
            .map((m) => m.content)
            .join("\n");
          return { text: `Summarized using ${toolText.includes("Q2-Report-Draft.pdf") ? "Q2-Report-Draft.pdf" : "other"}` };
        },
      );

      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 2,
        message: {
          message_id: 2,
          chat: { id: 55503, type: "private" },
          from: { id: 55503, is_bot: false, first_name: "Alice", username: "alice" },
          text: "Summarize the quarterly report",
        },
      });
      await h.runner.drain();
      await h.im.drain();

      const cardCall = [...h.tg.calls].reverse().find((c) => c.method === "sendMessage" && c.body.reply_markup !== undefined);
      expect(cardCall).toBeDefined();
      const markup = required(cardCall).body.reply_markup as TelegramInlineKeyboardMarkup;
      const buttons = markup.inline_keyboard.flat();
      expect(buttons).toHaveLength(2);
      for (const btn of buttons) {
        expect(btn.callback_data).toMatch(/^pol1:[0-9a-f]{24}$/);
        expect(Buffer.byteLength(required(btn.callback_data), "utf8")).toBeLessThanOrEqual(64);
      }
      expect(buttons[1]?.text).toBe("Q2-Report-Draft.pdf");

      const strangerTap = await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 3,
        callback_query: {
          id: "cb-stranger",
          from: { id: 99999, is_bot: false, first_name: "Eve" },
          message: { message_id: 101, chat: { id: 55503, type: "private" } },
          data: required(buttons[1]?.callback_data),
        },
      });
      expect(strangerTap.status).toBe(200);
      const homeJobId = required(h.store.getBotHead(h.CITY, h.ALICE, "muse")?.homeJobId);
      expect(h.store.getJob(homeJobId)?.state).toBe("waiting_approval");

      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const persist = h.store.persist.bind(h.store);
      const blocked = vi.spyOn(h.store, "persist").mockImplementation(async () => {
        await barrier;
        await persist();
      });
      const tap = postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 4,
        callback_query: {
          id: "cb-alice-1",
          from: { id: 55503, is_bot: false, first_name: "Alice", username: "alice" },
          message: { message_id: 101, chat: { id: 55503, type: "private" } },
          data: required(buttons[1]?.callback_data),
        },
      });
      try {
        await vi.waitFor(() => expect(h.store.getJob(homeJobId)?.state).not.toBe("waiting_approval"));
        const token = required(buttons[1]?.callback_data).slice(5);
        expect(required(h.store.im.getCallback(token)).settledAt).toBeUndefined();
        expect(h.tg.calls.some((c) => c.method === "editMessageText" || c.method === "answerCallbackQuery")).toBe(false);
      } finally {
        blocked.mockRestore();
        release();
      }
      expect((await tap).status).toBe(200);
      await h.runner.drain();
      await h.im.drain();

      expect(h.store.getJob(homeJobId)?.state).toBe("done");
      expect(h.tg.calls.some((c) => c.method === "answerCallbackQuery" && c.body.callback_query_id === "cb-alice-1")).toBe(true);
      const editCall = h.tg.calls.find((c) => c.method === "editMessageText");
      expect(editCall).toBeDefined();
      expect(String(required(editCall).body.text)).toContain("✓ Q2-Report-Draft.pdf");
      expect(required(editCall).body.reply_markup).toEqual({ inline_keyboard: [] });
      expect(
        h.tg.calls.some((c) => c.method === "sendMessage" && String(c.body.text).includes("Summarized using Q2-Report-Draft.pdf")),
      ).toBe(true);

      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 5,
        callback_query: {
          id: "cb-alice-dup",
          from: { id: 55503, is_bot: false, first_name: "Alice", username: "alice" },
          message: { message_id: 101, chat: { id: 55503, type: "private" } },
          data: required(buttons[1]?.callback_data),
        },
      });
      expect(
        h.tg.calls.some(
          (c) => c.method === "answerCallbackQuery" && c.body.callback_query_id === "cb-alice-dup" && c.body.text === "Already settled.",
        ),
      ).toBe(true);

      h.scriptedReplies.push(
        () => ({
          text: "",
          calls: [
            {
              id: "ask-free-text",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({ prompt: "What title should we use?", options: [] }),
              },
            },
          ],
        }),
        (req) => {
          const toolText = req.messages
            .filter((m) => m.role === "tool")
            .map((m) => m.content)
            .join("\n");
          return { text: `Using title: ${toolText.includes("Spring Notes") ? "Spring Notes" : "unknown"}` };
        },
      );

      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 6,
        message: {
          message_id: 3,
          chat: { id: 55503, type: "private" },
          from: { id: 55503, is_bot: false, first_name: "Alice", username: "alice" },
          text: "Draft an announcement",
        },
      });
      await h.runner.drain();
      await h.im.drain();
      expect(h.store.getJob(homeJobId)?.state).toBe("waiting_approval");

      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 7,
        message: {
          message_id: 4,
          chat: { id: 55503, type: "private" },
          from: { id: 55503, is_bot: false, first_name: "Alice", username: "alice" },
          text: "Spring Notes",
        },
      });
      await h.runner.drain();
      await h.im.drain();
      expect(h.store.getJob(homeJobId)?.state).toBe("done");
      expect(h.tg.calls.some((c) => c.method === "sendMessage" && String(c.body.text).includes("Using title: Spring Notes"))).toBe(true);
    } finally {
      await h.dispose();
    }
  });

  test("7. settling or stopping an approval in Demos Web bidirectionally retires the Telegram inline keyboard", async () => {
    const h = await makeHarness();
    const token = "123456:SECRET_BIDIR_TOKEN";
    h.tg.botUsers.set(token, { id: 888401, username: "muse_bidir_bot", first_name: "Muse" });

    try {
      const conn = (await h.provider.call("im-connect", { platform: "telegram", bot: "muse", token }, { asker: h.ALICE, to: h.CITY })) as {
        channel: { claimUrl: string };
      };
      const hook = required(h.tg.webhooks.get(token));
      const claimCode = required(/start=claim_([A-Za-z0-9_-]+)$/.exec(conn.channel.claimUrl)?.[1]);
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: 55504, type: "private" },
          from: { id: 55504, is_bot: false, first_name: "Alice", username: "alice" },
          text: `/start claim_${claimCode}`,
        },
      });

      h.scriptedReplies.push(
        () => ({
          text: "",
          calls: [
            {
              id: "ask-web-settle",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({ prompt: "Pick a tone", options: ["Direct", "Warm"] }),
              },
            },
          ],
        }),
        () => ({ text: "Done in Demos." }),
      );

      const request = (id: number, text: string) =>
        postWebhook(h.im, hook.url, hook.secretToken, {
          update_id: id,
          message: {
            message_id: id,
            chat: { id: 55504, type: "private" },
            from: { id: 55504, is_bot: false, first_name: "Alice" },
            text,
          },
        });
      await request(2, "Write a short bio");
      await h.runner.drain();
      await h.im.drain();

      const started = { job: required(h.store.getBotHead(h.CITY, h.ALICE, "muse")?.homeJobId) };
      const pendingCallId = h.store.getJob(started.job)?.pending?.callId;
      expect(pendingCallId).toBeTruthy();
      expect(h.tg.calls.some((c) => c.method === "sendMessage" && c.body.reply_markup !== undefined)).toBe(true);

      await h.provider.call(
        "approve",
        { job: started.job, callId: required(pendingCallId), allow: true, input: JSON.stringify({ answer: "Direct" }) },
        { asker: h.ALICE, to: h.CITY },
      );
      await h.runner.drain();
      await h.im.drain();

      const editCalls = h.tg.calls.filter((c) => c.method === "editMessageText");
      expect(editCalls).toHaveLength(1);
      expect(required(editCalls[0]).body.reply_markup).toEqual({ inline_keyboard: [] });
      expect(String(required(editCalls[0]).body.text)).toContain("✓ Direct");

      h.scriptedReplies.push(() => ({
        text: "",
        calls: [
          {
            id: "ask-web-stop",
            type: "function",
            function: {
              name: "ask_owner",
              arguments: JSON.stringify({ prompt: "Proceed with cleanup?", options: ["Yes", "No"] }),
            },
          },
        ],
      }));
      await request(3, "Clean up drafts");
      await h.runner.drain();
      await h.im.drain();
      expect(h.store.getJob(started.job)?.state).toBe("waiting_approval");

      await h.provider.call("stop", { job: started.job }, { asker: h.ALICE, to: h.CITY });
      await h.im.drain();
      const allEdits = h.tg.calls.filter((c) => c.method === "editMessageText");
      expect(allEdits).toHaveLength(2);
      expect(required(allEdits[1]).body.reply_markup).toEqual({ inline_keyboard: [] });
    } finally {
      await h.dispose();
    }
  });

  test("8. city group gets a reminder and the coordinator reviews the full notice in Pol", async () => {
    const h = await makeHarness();
    const token = "123456:SECRET_CITY_TOKEN";
    h.tg.botUsers.set(token, { id: 888501, username: "zuzalu_city_bot", first_name: "City Clerk" });

    try {
      await expect(
        h.provider.call("im-connect", { platform: "telegram", bot: "city", owner: h.CITY, token }, { asker: h.RESIDENT, to: h.CITY }),
      ).rejects.toMatchObject({ word: "deny" });

      const conn = (await h.provider.call(
        "im-connect",
        { platform: "telegram", bot: "city", owner: h.CITY, token },
        { asker: h.ALICE, to: h.CITY },
      )) as { channel: { claimUrl: string } };
      const hook = required(h.tg.webhooks.get(token));
      const claimCode = required(/start=claim_([A-Za-z0-9_-]+)$/.exec(conn.channel.claimUrl)?.[1]);

      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 1,
          message_thread_id: 42,
          chat: { id: -100777, type: "supergroup", title: "City Operations" },
          from: { id: 55505, is_bot: false, first_name: "Alice", username: "alice" },
          text: `/start claim_${claimCode}`,
        },
      });

      await h.provider.call("pass-grant", { bot: "pol", can: ["agent/publish-notice"], ttlSeconds: 3600 }, { asker: h.ALICE, to: h.CITY });
      const pass = h.store.getCityPass(h.CITY, "pol");
      expect(pass).toBeDefined();

      h.scriptedReplies.push(
        () => ({
          text: "",
          calls: [
            {
              id: "city-notice-1",
              type: "function",
              function: {
                name: "publish_city_notice",
                arguments: JSON.stringify({ title: "Town Hall", text: "Doors open at noon." }),
              },
            },
          ],
        }),
        () => ({ text: "Published city notice." }),
      );

      const started = (await h.provider.call(
        "start",
        { owner: h.CITY, ask: "Publish Town Hall notice" },
        { asker: h.ALICE, to: h.CITY, holder: required(pass).who, cap: required(pass).cap },
      )) as { job: string };
      await h.runner.drain();
      await h.im.drain();

      const approvalMsg = [...h.tg.calls].reverse().find((c) => c.method === "sendMessage" && c.body.reply_markup !== undefined);
      expect(approvalMsg).toBeDefined();
      expect(required(approvalMsg).body.chat_id).toBe("-100777");
      expect(required(approvalMsg).body.message_thread_id).toBe(42);
      expect(JSON.stringify(approvalMsg)).not.toMatch(/Town Hall|Doors open|callback_data/);
      expect(JSON.stringify(approvalMsg)).toContain("Open in Pol");
      const pending = required(h.store.getJob(started.job)?.pending);
      expect(pending.input).toContain("Doors open at noon.");
      const recordsBeforeTap = [...h.publishedRecords];
      const channel = required(h.store.im.getChannel(h.CITY, h.CITY, "city", "telegram"));
      const legacy = randomBytes(12).toString("hex");
      h.store.im.saveCallbacks([
        {
          token: legacy,
          channelId: channel.channelId,
          jobId: started.job,
          callId: pending.callId,
          chatId: "-100777",
          messageId: "101",
          promptText: "Town Hall",
          label: "Approve",
          allow: true,
          createdAt: 1,
        },
      ]);
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 2,
        callback_query: {
          id: "cb-city-approve",
          from: { id: 55505, is_bot: false, first_name: "Alice", username: "alice" },
          message: { message_id: 101, chat: { id: -100777, type: "supergroup" } },
          data: `pol1:${legacy}`,
        },
      });
      await h.runner.drain();
      await h.im.drain();

      expect(h.store.getJob(started.job)?.state).toBe("waiting_approval");
      expect(h.publishedRecords).toEqual(recordsBeforeTap);
      expect(h.publishedRecords.some((r) => r.type === "notice/post")).toBe(false);
      await h.provider.call("approve", { job: started.job, callId: pending.callId, allow: true }, { asker: h.ALICE, to: h.CITY });
      await h.runner.drain();
      await h.im.drain();
      expect(h.store.getJob(started.job)?.state).toBe("done");
      expect(h.publishedRecords.some((r) => r.type === "notice/post" && r.body?.text === "Doors open at noon.")).toBe(true);
      expect(JSON.stringify(h.tg.calls)).not.toMatch(/Town Hall|Doors open|Published city notice/);

      h.coordinators.delete(h.ALICE);
      const turnsBeforeRevoked = h.modelTurns.length;
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 3,
        message: {
          message_id: 2,
          message_thread_id: 42,
          chat: { id: -100777, type: "supergroup", title: "City Operations" },
          from: { id: 55505, is_bot: false, first_name: "Alice", username: "alice" },
          text: "Start another city task",
        },
      });
      await h.runner.drain();
      expect(h.modelTurns.length).toBe(turnsBeforeRevoked);
    } finally {
      await h.dispose();
    }
  });

  test.each(["muse", "city"])("automatic %s notifications never relay draft text or raw errors", async (bot) => {
    const h = await makeHarness();
    try {
      const owner = bot === "city" ? h.CITY : h.ALICE;
      const chat = bot === "city" ? { id: -100777, type: "supergroup" } : { id: 55501, type: "private" };
      const token = "123456:TEST_REMINDERS_TOKEN";
      const { channel } = await h.im.connectChannel(h.ALICE, { platform: "telegram", bot, owner, token });
      const hook = required(h.tg.webhooks.get(token));
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 1,
          chat,
          from: { id: 55501, is_bot: false, first_name: "Alice" },
          text: startClaim(channel.claimUrl),
        },
      });
      const saved = required(h.store.im.getChannel(h.CITY, owner, bot, "telegram"));
      expect(saved.notify).toBe("review");
      const job = () =>
        h.store.createJob({
          city: h.CITY,
          asker: h.ALICE,
          owner,
          ...(bot === "city" ? {} : { bot }),
          ask: "Prepare a draft",
          slot: "default",
          think: false,
          now: saved.updatedAt,
        }).job;
      const start = h.tg.calls.length;
      const draft = {
        state: "done",
        text: "Unreviewed text",
        deliverables: [{ kind: "report", id: "review", title: "Private", summary: "Preview", body: "Never relay", createdAt: 1 }],
      } as const;
      const review = job();
      h.im.onTurnFinished(review, draft);
      h.im.onTurnFinished(review, draft);
      h.im.onTurnFinished(job(), { state: "done", text: "Unrelated text" });
      h.im.onTurnFinished({ ...job(), queuedRoutine: true }, { state: "failed", error: "Private diagnostics" });
      await h.im.drain();
      h.store.im.updateChannel(saved.channelId, { notify: "all", updatedAt: saved.updatedAt + 1 });
      h.im.onTurnFinished(job(), { state: "done", text: "Private update" });
      await h.im.drain();
      h.store.im.updateChannel(saved.channelId, { notify: "reply", updatedAt: saved.updatedAt + 2 });
      h.im.onTurnFinished(job(), draft);
      await h.im.drain();
      const notifications = h.tg.calls.slice(start).filter((c) => c.method === "sendMessage");
      expect(notifications.map((c) => c.body.text)).toEqual(["Draft ready for review in Pol.", "Task failed.", "Task completed in Pol."]);
      expect(notifications.every((c) => c.body.chat_id === String(chat.id))).toBe(true);
      expect(JSON.stringify(notifications)).not.toMatch(/Unreviewed|Private|Preview|Never relay|Unrelated/);
    } finally {
      await h.dispose();
    }
  });

  test.each(["project", "previous project", "group", "holder", "cap", "different bot", "different asker"])(
    "personal Telegram ignores an unrelated %s session even with a stale route and home",
    async (kind) => {
      const h = await makeHarness();
      try {
        await pair(h);
        const channel = required(h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram"));
        const hook = required(h.tg.webhooks.get("123456:TEST_OWNER_APPROVAL_TOKEN"));
        const { job } = h.store.createJob({
          city: h.CITY,
          asker: kind === "different asker" ? h.RESIDENT : h.ALICE,
          owner: h.ALICE,
          bot: kind === "different bot" ? "other" : "muse",
          ask: "Private question",
          slot: "main",
          think: false,
          now: 1,
          ...(kind === "holder" ? { holder: h.RESIDENT } : {}),
          ...(kind === "cap" ? { cap: "private" } : {}),
          ...(kind === "project" ? { clientId: "dmp_" + "a".repeat(24) + "_" + "b".repeat(64) } : {}),
          ...(kind === "previous project" ? { clientId: "personal-" + "c".repeat(64) + "-1-" + "a".repeat(24) } : {}),
          ...(kind === "group" ? { clientId: "dmr_" + "a".repeat(24) + "_" + "b".repeat(24) + "_0" } : {}),
        });
        h.store.upsertBotHead({ city: h.CITY, owner: h.ALICE, bot: "muse", homeJobId: job.id, updatedAt: 2 });
        h.store.im.setJobRoute({ jobId: job.id, channelId: channel.channelId, chatId: "55501", updatedAt: 2 });
        const pending = { callId: "review", tool: "ask_owner", input: "{}" };
        const token = "1".repeat(24);
        h.store.im.saveCallbacks([
          {
            ...pending,
            jobId: job.id,
            channelId: channel.channelId,
            chatId: "55501",
            messageId: "101",
            promptText: "Private question",
            label: "Agree",
            allow: true,
            token,
            createdAt: 2,
          },
        ]);
        h.store.parkApproval(job.id, 7, pending, undefined, 2);
        await h.store.persist();
        const start = h.tg.calls.length;
        h.im.onApprovalParked(job, pending);
        await h.im.drain();
        const from = { id: 55501, is_bot: false, first_name: "Owner" };
        const chat = { id: 55501, type: "private" };
        await postWebhook(h.im, hook.url, hook.secretToken, {
          update_id: 2,
          callback_query: { id: "cb-stale", from, message: { message_id: 101, chat }, data: "pol1:" + token },
        });
        expect(h.store.getJob(job.id)?.state).toBe("waiting_approval");
        h.im.onApprovalSettled(job, pending.callId, { allow: true, approver: h.ALICE });
        h.store.finishJob(job.id, { state: "stopped", reason: "stopped" }, 3);
        h.im.onTurnFinished(job, { state: "done", text: "Private text" });
        await h.im.drain();
        expect(h.store.im.getJobRoute(job.id)).toBeUndefined();
        h.store.im.updateChannel(channel.channelId, { notify: "all", updatedAt: channel.updatedAt + 1 });
        h.im.onApprovalParked(job, { ...pending, callId: "unrouted" });
        h.im.onTurnFinished(job, { state: "done", text: "Private text" });
        await h.im.drain();
        expect(h.tg.calls.slice(start)).toEqual([]);
        await postWebhook(h.im, hook.url, hook.secretToken, {
          update_id: 3,
          message: { message_id: 3, from, chat, text: "New personal conversation" },
        });
        await h.runner.drain();
        await h.im.drain();
        const current = required(h.store.getBotHead(h.CITY, h.ALICE, "muse")?.homeJobId);
        expect(current).not.toBe(job.id);
        expect(h.store.getJob(current)).toMatchObject({ state: "done", asker: h.ALICE, owner: h.ALICE, bot: "muse" });
        expect(h.modelTurns).toEqual(["New personal conversation"]);
      } finally {
        await h.dispose();
      }
    },
  );

  test("a private chat cannot see or answer a question opened in Pol", async () => {
    const h = await makeHarness();
    try {
      await pair(h);
      h.scriptedReplies.push(() => ({
        text: "",
        calls: [
          {
            id: "ask-in-pol",
            type: "function",
            function: { name: "ask_owner", arguments: JSON.stringify({ prompt: "Enter private notes", options: [] }) },
          },
        ],
      }));
      const started = await h.runner.startChat(h.ALICE, { bot: "muse", continueBot: true, role: "general", ask: "Edit a note" });
      await h.runner.drain();
      await h.im.drain();
      const notice = required(h.tg.calls.filter((call) => call.method === "sendMessage").at(-1));
      expect(JSON.stringify(notice)).toContain("Open in Pol");
      expect(JSON.stringify(notice)).not.toMatch(/private notes|callback_data/);
      const hook = required(h.tg.webhooks.get("123456:TEST_OWNER_APPROVAL_TOKEN"));
      const unrelated = (id: number) =>
        postWebhook(h.im, hook.url, hook.secretToken, {
          update_id: id,
          message: {
            message_id: id,
            chat: { id: 55501, type: "private" },
            from: { id: 55501, is_bot: false, first_name: "Alice" },
            text: "Unrelated request",
          },
        });
      await unrelated(2);
      await h.runner.drain();
      expect(h.store.getJob(started.job)?.state).toBe("waiting_approval");
      expect(h.store.im.getJobRoute(started.job)).toBeUndefined();
      const { job } = h.store.createJob({ city: h.CITY, asker: h.ALICE, bot: "muse", ask: "Draft", slot: "default", think: false, now: 1 });
      h.store.upsertBotHead({ city: h.CITY, owner: h.ALICE, bot: "muse", homeJobId: job.id, updatedAt: 2 });
      await unrelated(3);
      expect(h.store.im.getJobRoute(job.id)).toBeUndefined();
      h.im.onTurnFinished(job, { state: "done", text: "Private notes from Pol" });
      await h.im.drain();
      expect(JSON.stringify(h.tg.calls)).not.toContain("Private notes from Pol");
    } finally {
      await h.dispose();
    }
  });

  test("concurrent approval reminders register only the buttons on the delivered message", async () => {
    const h = await makeHarness();
    try {
      await pair(h);
      const channel = required(h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram"));
      const { job } = h.store.createJob({
        city: h.CITY,
        asker: h.ALICE,
        bot: "muse",
        ask: "Review a draft",
        slot: "default",
        think: false,
        now: 1,
      });
      h.store.im.setJobRoute({ jobId: job.id, channelId: channel.channelId, chatId: "55501", updatedAt: 1 });
      const pending = { callId: "review", tool: "ask_owner", input: "{}" };
      const start = h.tg.calls.length;
      h.im.onApprovalParked(job, pending);
      h.im.onApprovalParked(job, pending);
      h.im.onApprovalSettled(job, pending.callId, { allow: false, approver: h.ALICE });
      await h.im.drain();
      h.im.onApprovalParked(job, pending);
      await h.im.drain();
      expect(h.tg.calls.slice(start).map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
      expect(h.store.im.settleCallbacksAtomically(job.id, pending.callId, "Duplicate", 2)).toEqual([]);
    } finally {
      await h.dispose();
    }
  });

  test("concurrent deliveries share the result and an ambiguous reply never triggers a resend", async () => {
    const h = await makeHarness();
    try {
      await pair(h);
      const channel = required(h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram"));
      const send = (operationId: string) => h.im.deliverCard(channel, { chatId: "55501" }, { operationId, text: operationId });
      const observed: string[] = [];
      h.tg.intercept = (call) => {
        if (call.method !== "sendMessage") return;
        const id = String(call.body.text);
        observed.push(id);
        if (id === "interrupted") throw new Error("Connection closed");
        if (id === "truncated") return new Response("{", { status: 200 });
        if (id === "missing-id") return Response.json({ ok: true, result: {} });
        if (id === "rejected" && observed.filter((item) => item === id).length === 1) return Response.json({ ok: false }, { status: 400 });
      };
      const first = send("notice");
      const duplicate = send("notice");
      const restored = await AgentStore.open(join(required(h.store.root), "agent.sqlite"));
      try {
        const other = new ImConnectorService({
          city: h.CITY,
          store: restored,
          runner: h.runner,
          isCoordinator: (did) => h.coordinators.has(did),
          fetchImpl: h.tg.fetchImpl,
        });
        expect(restored.im.getReceipt("notice")?.status).toBe("uncertain");
        const recovered = other.deliverCard(channel, { chatId: "55501" }, { operationId: "notice", text: "notice" });
        const [sent, replay, skipped] = await Promise.all([first, duplicate, recovered]);
        expect(observed).toEqual(["notice"]);
        expect(sent.status).toBe("confirmed");
        expect(replay).toMatchObject({ status: "confirmed", messageId: sent.messageId, skipped: true });
        expect(skipped).toMatchObject({ status: "uncertain", skipped: true });
        expect(restored.im.getReceipt("notice")?.status).toBe("confirmed");
        other.dispose();
      } finally {
        await restored.close();
      }
      await expect(send("notice")).resolves.toMatchObject({ status: "confirmed", skipped: true });
      for (const id of ["interrupted", "truncated", "missing-id"]) {
        const results = await Promise.all([send(id), send(id)]);
        expect(results.map((r) => r.status)).toEqual(["uncertain", "uncertain"]);
        expect(h.store.im.getReceipt(id)?.status).toBe("uncertain");
        await expect(send(id)).resolves.toMatchObject({ status: "uncertain", skipped: true });
      }
      const rejected = await Promise.all([send("rejected"), send("rejected")]);
      expect(rejected.map((r) => r.status)).toEqual(["failed", "failed"]);
      await expect(send("rejected")).resolves.toMatchObject({ status: "confirmed" });
      expect(observed).toEqual(["notice", "interrupted", "truncated", "missing-id", "rejected", "rejected"]);
    } finally {
      await h.dispose();
    }
  });

  test("9. outbound delivery retries 429, marks 502 uncertain without duplicate resend, ignores message-not-modified, and redacts tokens", async () => {
    expect(redactTelegramSecrets("Failed calling https://api.telegram.org/bot123456:SECRET_ABC/sendMessage")).toBe(
      "Failed calling https://api.telegram.org/bot<redacted>/sendMessage",
    );

    const h = await makeHarness();
    const token = "123456:SECRET_REDACT_TEST";
    h.tg.botUsers.set(token, { id: 888601, username: "muse_retry_bot", first_name: "Muse" });

    try {
      const conn = (await h.provider.call("im-connect", { platform: "telegram", bot: "muse", token }, { asker: h.ALICE, to: h.CITY })) as {
        channel: { claimUrl: string };
      };
      const hook = required(h.tg.webhooks.get(token));
      const claimCode = required(/start=claim_([A-Za-z0-9_-]+)$/.exec(conn.channel.claimUrl)?.[1]);
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: 55506, type: "private" },
          from: { id: 55506, is_bot: false, first_name: "Alice", username: "alice" },
          text: `/start claim_${claimCode}`,
        },
      });

      const channel = required(h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram"));

      let rateLimitHits = 0;
      h.tg.intercept = (call) => {
        if (call.method === "sendMessage" && call.body.text === "Rate limited hello" && rateLimitHits === 0) {
          rateLimitHits++;
          return new Response(
            JSON.stringify({
              ok: false,
              error_code: 429,
              description: "Too Many Requests: retry later",
              parameters: { retry_after: 0 },
            }),
            { status: 429 },
          );
        }
        return undefined;
      };

      const res429 = await h.im.deliverCard(channel, { chatId: "55506" }, { operationId: "op-429", text: "Rate limited hello" });
      expect(res429.status).toBe("confirmed");
      expect(rateLimitHits).toBe(1);
      expect(h.store.im.getReceipt("op-429")?.status).toBe("confirmed");

      let badGatewayHits = 0;
      h.tg.intercept = (call) => {
        if (call.method === "sendMessage" && call.body.text === "Uncertain send") {
          badGatewayHits++;
          return new Response(
            JSON.stringify({
              ok: false,
              error_code: 502,
              description: `Upstream error at bot${token}/sendMessage`,
            }),
            { status: 502 },
          );
        }
        if (call.method === "editMessageText") {
          return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message is not modified" }), {
            status: 400,
          });
        }
        return undefined;
      };

      const res502 = await h.im.deliverCard(channel, { chatId: "55506" }, { operationId: "op-502", text: "Uncertain send" });
      expect(res502.status).toBe("uncertain");
      expect(res502.error).toContain("bot<redacted>");
      expect(res502.error).not.toContain(token);
      expect(badGatewayHits).toBe(1);

      const retry502 = await h.im.deliverCard(channel, { chatId: "55506" }, { operationId: "op-502", text: "Uncertain send" });
      expect(retry502.status).toBe("uncertain");
      expect(retry502.skipped).toBe(true);
      expect(badGatewayHits).toBe(1);

      const listed = await h.provider.call("im-list", { bot: "muse" }, { asker: h.ALICE, to: h.CITY });
      expect(JSON.stringify(listed)).not.toContain(token);
      expect(JSON.stringify(listed)).toContain("bot<redacted>");

      const client = new TelegramBotClient(token, { fetchImpl: h.tg.fetchImpl });
      await expect(client.editMessageText({ chatId: "55506", messageId: "101", text: "Same" })).resolves.toBeUndefined();
    } finally {
      await h.dispose();
    }
  });

  test("10. toggle pauses inbound/outbound, reclaim refreshes claim link, and disconnect deletes webhook and wipes secrets", async () => {
    const h = await makeHarness();
    const token = "123456:SECRET_TOGGLE_TOKEN";
    h.tg.botUsers.set(token, { id: 888701, username: "muse_toggle_bot", first_name: "Muse" });

    try {
      const conn = (await h.provider.call("im-connect", { platform: "telegram", bot: "muse", token }, { asker: h.ALICE, to: h.CITY })) as {
        channel: { claimUrl: string };
      };
      const hook = required(h.tg.webhooks.get(token));
      const claimCode = required(/start=claim_([A-Za-z0-9_-]+)$/.exec(conn.channel.claimUrl)?.[1]);
      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: 55507, type: "private" },
          from: { id: 55507, is_bot: false, first_name: "Alice", username: "alice" },
          text: `/start claim_${claimCode}`,
        },
      });

      const paused = (await h.provider.call(
        "im-toggle",
        { platform: "telegram", bot: "muse", enabled: false },
        { asker: h.ALICE, to: h.CITY },
      )) as { channel: { enabled: boolean } };
      expect(paused.channel.enabled).toBe(false);

      await postWebhook(h.im, hook.url, hook.secretToken, {
        update_id: 2,
        message: {
          message_id: 2,
          chat: { id: 55507, type: "private" },
          from: { id: 55507, is_bot: false, first_name: "Alice", username: "alice" },
          text: "Should be paused",
        },
      });
      await h.runner.drain();
      await h.im.drain();
      expect(h.modelTurns).toHaveLength(0);

      const sendCountBeforeWebJob = h.tg.calls.filter((c) => c.method === "sendMessage").length;
      await h.provider.call("start", { bot: "muse", continueBot: true, ask: "Web job while paused" }, { asker: h.ALICE, to: h.CITY });
      await h.runner.drain();
      await h.im.drain();
      expect(h.tg.calls.filter((c) => c.method === "sendMessage").length).toBe(sendCountBeforeWebJob);

      const resumed = (await h.provider.call(
        "im-toggle",
        { platform: "telegram", bot: "muse", enabled: true },
        { asker: h.ALICE, to: h.CITY },
      )) as { channel: { enabled: boolean } };
      expect(resumed.channel.enabled).toBe(true);

      const reclaimed = (await h.provider.call(
        "im-connect",
        { platform: "telegram", bot: "muse", mode: "reclaim" },
        { asker: h.ALICE, to: h.CITY },
      )) as { channel: { status: string; claimUrl?: string } };
      expect(reclaimed.channel.status).toBe("pending_claim");
      expect(reclaimed.channel.claimUrl).toMatch(/^https:\/\/t\.me\/muse_toggle_bot\?start=claim_/);
      expect(reclaimed.channel.claimUrl).not.toBe(conn.channel.claimUrl);

      const disconnected = (await h.provider.call(
        "im-disconnect",
        { platform: "telegram", bot: "muse" },
        { asker: h.ALICE, to: h.CITY },
      )) as { disconnected: boolean };
      expect(disconnected.disconnected).toBe(true);
      expect(h.tg.calls.some((c) => c.token === token && c.method === "deleteWebhook")).toBe(true);
      expect(h.store.im.getChannel(h.CITY, h.ALICE, "muse", "telegram")).toBeUndefined();

      const afterDisconnectWebhook = await postWebhook(h.im, hook.url, hook.secretToken, { update_id: 99 });
      expect(afterDisconnectWebhook.status).toBe(404);
    } finally {
      await h.dispose();
    }
  });
});
