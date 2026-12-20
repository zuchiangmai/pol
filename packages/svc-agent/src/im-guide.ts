import { createHash, randomBytes } from "node:crypto";
import { parseAssistantRoster } from "@pol/app-kit";
import {
  containsTelegramToken,
  type TelegramConfirmation,
  type TelegramRequest,
  type TelegramTurn,
  validTelegramUsername,
} from "@pol/contract/svc/telegram";
import { SvcFailure } from "@pol/svc-kit";
import type { ImConnectorService } from "./im-connector.ts";
import type { AgentImChannelRow } from "./im-store.ts";
import type { AgentStore } from "./store.ts";

function tag(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 4);
}

function slug(value: string) {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function telegramNames(input: TelegramRequest, owner: string) {
  const handle = (slug(input.handle ?? "") || tag(owner)).slice(0, 12);
  const main = input.bot === (input.main || "pol");
  const city = input.bot === "city";
  const name = input.bots?.find((b) => b.id === input.bot)?.name;
  const part = (slug(name ?? "") || slug(input.bot) || tag(input.bot)).slice(0, 10);
  const stem = city ? "zcm_city" : main ? `zcm_${handle}` : `zcm_${handle}_${part}`;
  const fallback = city ? "zcm_city" : `zcm_${handle}`;
  const names = [
    stem,
    city ? "zcm_coord" : main ? `zcm_${handle}_pol` : `${handle}_${part}`,
    ...(main ? [`${handle}_zcm`] : []),
    ...[2, 3, 4].map((n) => stem + n),
    `${fallback}_${tag(`${owner}/${input.bot}`)}`,
  ];
  return [...new Set(names.map((n) => `${n}_bot`).filter(validTelegramUsername))];
}

type GuideContext = { owner: string; taken: string[]; channel?: AgentImChannelRow | undefined };
const collision = /重名|换一个|換一個|已占|已佔|occupied|taken|try another|another (?:name|username)/i;
const existingToken = /令牌|密钥|已有|已经有|token|botfather|existing/i;
const createBot =
  /(?:新建|创建|新开|新注册|注册).*(?:机器人|telegram|bot)|(?:^|[\s,，。:：])(?:想|要|我要|我想要?|请?帮我|那就)?(?:新建|创建|建|弄)(?:一个|个)?[吧。！!]?$|^(?:我)?(?:没有|还没|没)(?:有|有过)?(?:令牌|token|机器人)?[。！!]?$|新机器人|\b(?:new|create)\b(?:.*\bbot\b|[.!]?$)/i;
const telegram = /telegram|电报|\btg\b/i;
const sendMessage = /发送|推送一条|发(?=到|给|一?[条个]|消息|信息|[:：])|\bsend\b/i;
const prefs =
  /推送|接上|接入|通知|审批|只回复|只要|全部|仅回复|[配设]置|notify|review|approv|only replies|all updates|preferences|settings/i;

function personalMessage(text: string, action: RegExpExecArray) {
  const prefix = text.slice(0, action.index);
  if (/群|频道|@|\b(?:group|channel)\b|给(?!\s*(?:我自己|我|自己|本人|telegram|电报|tg)\s*$)/i.test(prefix)) return undefined;
  let body = text.slice(action.index + action[0].length).trim();
  const destination = /^(?:(?:到|给)\s*(?:我自己|自己|本人|我(?=$|[\s:：，,]))|(?:到|给|to\b)?\s*(?:电报|telegram|(?:me|myself|tg)\b))/i;
  const detail = /^(?:一?[条个]|消息|信息|私聊|message\b|a(?=\s+(?:telegram|message)\b))/i;
  for (;;) {
    const token = destination.exec(body) ?? detail.exec(body);
    if (!token) break;
    body = body.slice(token[0].length).trimStart();
  }
  if (/^(?:到|给|@|的?(?:群|频道)|\b(?:to|group|channel)\b|\S+\s+(?:a\s+)?telegram\s+message\b)/i.test(body)) return undefined;
  return body.replace(/^[:：，,]\s*/, "");
}

export function nextTelegramTurn(input: TelegramRequest, context: GuideContext): TelegramTurn {
  const { bot, step } = input;
  const text = input.text.trim();
  const channel = context.channel;
  if (containsTelegramToken(text)) throw new SvcFailure("bad");
  if (/^(?:不用了|取消|停止配置|cancel|never mind)[。.!！]?$/i.test(text)) return { bot, step: "cancel" };
  const action = telegram.test(text) || step === "prefs" || step === "edit" ? sendMessage.exec(text) : null;
  if (step === "compose" || action) {
    if (channel && !channel.enabled) return { bot, step: "paused" };
    const message = step === "compose" || !action ? text : personalMessage(text, action);
    if (message === undefined) return { bot, step: "recipient" };
    if (channel?.status === "connected") return message ? { bot, step: "send", card: "form", message } : { bot, step: "compose" };
    if (!message) return { bot, step: "missing" };
    if (channel?.status === "pending_claim") return { bot, step: "claim", card: "tg_claim", message };
    return { bot, step: "mode", message };
  }
  if (/断开|解绑|disconnect|unlink/i.test(text)) return channel ? { bot, step: "disconnect", card: "form" } : { bot, step: "missing" };
  const manual = text.match(/(?:用户名(?:改成|改为|换成)?|username(?: to)?)\s*[:：]?\s*@?([a-z0-9_]+)/i)?.[1]?.toLowerCase();
  const rotate = collision.test(text) && !manual;
  const creating = createBot.test(text);
  const token =
    text === "[redacted]" ||
    existingToken.test(text) ||
    (step === "mode" && /^(?:我)?(?:有|有了|有的|有一个|有啊|已经有了|yes)[.!。！]?$/i.test(text));
  const provisioning = creating || token || manual || rotate;
  if (channel && !channel.enabled && provisioning) return { bot, step: "paused" };
  if (channel?.status === "connected") {
    if (step === "paired") return { bot, step: "prefs" };
    if (prefs.test(text) || step === "configure") {
      const notify = /仅回复|只回复|不推送|only replies|reply only/i.test(text)
        ? "reply"
        : /全部|所有|all updates/i.test(text)
          ? "all"
          : /审批|审核|review/i.test(text)
            ? "review"
            : channel.notify;
      const inlineApproval = /不.*审批|关闭.*审批|disable.*approv/i.test(text)
        ? false
        : /开启.*审批|直接审批|enable.*approv/i.test(text)
          ? true
          : channel.inlineApproval;
      const mentions =
        input.bots?.filter((b) => b.id !== bot && b.name && text.toLowerCase().includes(b.name.toLowerCase())).map((b) => b.id) ?? [];
      const routedBots =
        bot === "city" || /只保留|只要自己|仅自己|just me/i.test(text) ? [] : [...new Set([...channel.routedBots, ...mentions])];
      const targets = bot === "city" ? [] : (input.bots?.filter((b) => b.id !== bot && b.id !== "city").map((b) => b.id) ?? []);
      const fields = ["notify", "inlineApproval"];
      if (targets.length) {
        if (mentions.length) fields.unshift("routedBots");
        else fields.push("routedBots");
      }
      return {
        bot,
        step: "edit",
        card: "form",
        notify,
        inlineApproval,
        routedBots: routedBots.filter((id) => targets.includes(id)),
        fields,
        targets,
      };
    }
    return { bot, step: provisioning || telegram.test(text) ? "prefs" : "pass" };
  }
  if (channel && !channel.enabled) return { bot, step: "paused" };
  if (provisioning && channel?.botToken) return { bot, step: "claim", card: "tg_claim" };
  if (!creating && token) return { bot, step: "token", card: "secret_input" };
  if (creating || manual || rotate) {
    const occupied = [
      ...new Set([...context.taken, ...(input.occupied ?? []), ...(rotate && input.username ? [input.username] : [])]),
    ].slice(-64);
    const candidates = telegramNames(input, context.owner).filter((n) => !occupied.includes(n));
    const name = input.bots?.find((b) => b.id === bot)?.name || bot;
    const display =
      input.display || (bot === "city" ? "ZuChiangMai" : bot === (input.main || "pol") ? "Pol · ZuChiangMai" : `${name} · Pol`);
    return { bot, step: "create", card: "tg_claim", display, username: manual ?? candidates[0] ?? "", candidates, occupied };
  }
  if (channel && (step === "resume" || telegram.test(text)))
    return {
      bot,
      step: "claim",
      card: "tg_claim",
      ...(channel.managedSuggestedUsername ? { username: channel.managedSuggestedUsername, display: channel.botDisplayName ?? bot } : {}),
    };
  const setup =
    step === "start" ||
    step === "resume" ||
    step === "scope" ||
    telegram.test(text) ||
    /个人|私聊|自己|personal|private|myself/i.test(text);
  return { bot, step: setup ? "mode" : "pass" };
}

type Ticket = { asker: string; bot: string; step: string; binding: string; expires: number; bots: string[] };

function binding(row: AgentImChannelRow) {
  return JSON.stringify([row.channelId, row.updatedAt, row.botUserId, row.targetChatId, row.targetThreadId, row.enabled, row.status]);
}

export function createTelegramGuide(opts: { city: string; store: AgentStore; service: ImConnectorService; now: () => number }) {
  const pending = new Map<string, Ticket>();
  const ownerOf = (asker: string, bot: string) => (bot === "city" ? opts.city : asker);
  const get = (asker: string, bot: string) => opts.store.im.getChannel(opts.city, ownerOf(asker, bot), bot, "telegram");
  const rosterOf = (owner: string) => parseAssistantRoster(opts.store.rosters.read({ city: opts.city, owner }).state);
  return {
    guide(asker: string, input: TelegramRequest): TelegramTurn {
      if (
        !/^[a-z0-9_-]{1,64}$/i.test(input.bot) ||
        input.text.length > 5000 ||
        (input.occupied?.length ?? 0) > 64 ||
        (input.bots?.length ?? 0) > 512 ||
        containsTelegramToken(JSON.stringify(input))
      )
        throw new SvcFailure("bad");
      const roster = rosterOf(asker);
      const bots = roster?.bots.filter((b) => !b.removed).map(({ id, name }) => ({ id, name })) ?? [...(input.bots ?? [])];
      if (!bots.some((b) => b.id === "pol") && !roster?.bots.some((b) => b.id === "pol" && b.removed))
        bots.push({ id: "pol", name: "Pol" });
      const owner = ownerOf(asker, input.bot);
      const channel = get(asker, input.bot);
      const taken = opts.store.im
        .listChannels(opts.city, owner)
        .filter((row) => row.bot !== input.bot)
        .flatMap((row) => [row.botUsername, row.managedSuggestedUsername].filter((v): v is string => !!v).map((v) => v.toLowerCase()));
      const turn = nextTelegramTurn({ ...input, bots, main: roster?.main || input.main || "pol" }, { owner, channel, taken });
      if (turn.step === "pass") return turn;
      const now = opts.now();
      for (const [key, row] of pending) if (row.expires <= now || (row.asker === asker && row.bot === input.bot)) pending.delete(key);
      if (turn.card !== "form" || !channel) return turn;
      if (pending.size >= 4096) throw new SvcFailure("busy");
      const ticket = randomBytes(20).toString("hex");
      pending.set(ticket, {
        asker,
        bot: input.bot,
        step: turn.step,
        binding: binding(channel),
        expires: now + 600_000,
        bots: bots.map((b) => b.id),
      });
      return { ...turn, ticket, recipient: channel.chatTitle || channel.linkedAccountLabel || channel.botUsername || input.bot };
    },
    async confirm(asker: string, input: TelegramConfirmation) {
      const entry = pending.get(input.ticket);
      const channel = get(asker, input.bot);
      if (
        !entry ||
        entry.asker !== asker ||
        entry.bot !== input.bot ||
        entry.step !== input.step ||
        entry.expires <= opts.now() ||
        !channel ||
        binding(channel) !== entry.binding
      )
        throw new SvcFailure("deny", "Review the current connection first.");
      pending.delete(input.ticket);
      if (input.step === "disconnect") {
        const result = await opts.service.disconnectChannel(asker, { platform: "telegram", bot: input.bot, owner: channel.owner });
        return { status: result.disconnected ? "disconnected" : "failed" };
      }
      if (channel.status !== "connected") throw new SvcFailure("bad");
      if (input.step === "edit") {
        const { notify, inlineApproval } = input;
        const routedBots = [...new Set(input.routedBots ?? [])];
        const roster = rosterOf(asker);
        if (
          (notify !== "review" && notify !== "reply" && notify !== "all") ||
          typeof inlineApproval !== "boolean" ||
          routedBots.some(
            (id) =>
              channel.owner === opts.city ||
              id === input.bot ||
              id === "city" ||
              !entry.bots.includes(id) ||
              (roster && id !== "pol" && !roster.bots.some((b) => b.id === id && !b.removed)),
          )
        )
          throw new SvcFailure("bad");
        const saved = opts.store.im.updateChannel(channel.channelId, { notify, inlineApproval, routedBots, updatedAt: opts.now() });
        return { status: saved ? "saved" : "failed" };
      }
      const message = input.message?.trim();
      if (
        input.step !== "send" ||
        !channel.enabled ||
        !channel.targetChatId ||
        !message ||
        message.length > 4096 ||
        containsTelegramToken(message)
      )
        throw new SvcFailure("bad");
      const result = await opts.service.deliverCard(
        channel,
        { chatId: channel.targetChatId, ...(channel.targetThreadId !== undefined ? { threadId: channel.targetThreadId } : {}) },
        { operationId: `owner:${input.ticket}`, text: message },
      );
      return { status: result.status };
    },
  };
}
