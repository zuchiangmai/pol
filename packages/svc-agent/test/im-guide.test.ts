import { validTelegramUsername } from "@pol/contract/svc/telegram";
import { expect, test } from "vitest";
import { nextTelegramTurn, telegramNames } from "../src/im-guide.ts";
import type { AgentImChannelRow } from "../src/im-store.ts";

const base = {
  bot: "demos",
  handle: "ada",
  main: "demos",
  bots: [
    { id: "demos", name: "Demos" },
    { id: "iris", name: "Iris" },
  ],
  text: "连接 Telegram",
};
const context = { owner: "did:zu:ada", taken: [] };
test("personal setup asks only about an existing token or a new bot, keeping the selected assistant", () => {
  expect(nextTelegramTurn(base, context)).toEqual({ bot: "demos", step: "mode" });
  for (const request of [
    { step: "start", text: "Connect Telegram" },
    { step: "start", text: "连接" },
    { step: "scope", text: "城邦" },
    { step: "resume", text: "Telegram" },
    { text: "接入 Telegram，接收城邦活动通知" },
    { text: "Connect Telegram for city updates" },
  ])
    expect(nextTelegramTurn({ ...base, ...request, bot: "iris" }, context)).toEqual({ bot: "iris", step: "mode" });
  expect(nextTelegramTurn({ ...base, step: "mode", text: "天气怎么样" }, context).step).toBe("pass");
});

test("explicit setup intent skips the question without inferring ownership from the text", () => {
  for (const text of ["帮我新建一个接收城邦通知的 Telegram 机器人", "连接 Telegram，新建一个", "Create a new city news bot"]) {
    expect(nextTelegramTurn({ ...base, bot: "iris", step: "start", text }, context)).toMatchObject({
      bot: "iris",
      step: "create",
      card: "tg_claim",
      display: "Iris · Pol",
    });
  }
  for (const text of [
    "接入 Telegram，已有令牌，用于城邦活动",
    "我已经有一个 Bot",
    "I have an existing bot",
    "I have a token for city notices",
    "[redacted]",
  ]) {
    expect(nextTelegramTurn({ ...base, bot: "iris", text }, context)).toEqual({ bot: "iris", step: "token", card: "secret_input" });
  }
  expect(nextTelegramTurn({ ...base, bot: "city", step: "start" }, context)).toEqual({ bot: "city", step: "mode" });
  expect(nextTelegramTurn({ ...base, bot: "city", text: "新建" }, context)).toMatchObject({
    bot: "city",
    step: "create",
    card: "tg_claim",
    display: "ZuChiangMai",
  });
});

const channel: AgentImChannelRow = {
  channelId: "fixture",
  hookId: "fixture",
  city: "did:zu:community",
  owner: context.owner,
  bot: "iris",
  platform: "telegram",
  enabled: true,
  status: "connected",
  webhookSecret: "",
  createdAt: 0,
  updatedAt: 0,
  inlineApproval: false,
  notify: "reply",
  routedBots: [],
};
const pending: AgentImChannelRow = { ...channel, status: "pending_claim", botToken: "saved" };

test.each([
  "帮我列出全部可以预约的空间",
  "帮我预约明天下午的阅览室，看看是不是需要审批",
  "这场活动设置 8 人上限，报名时请通知我",
  "设置报名人数上限为 8 人",
  "全部活动都需要审批",
  "只预约无需审批的房间",
  "关闭报名通知",
  "我只要两个座位",
  "帮我报名已有活动",
  "阅览室已占用，换一个能坐下八个人的空间",
  "用我自己的账号报名",
  "把活动邀请发送给报名的人",
  "帮我发一条活动通知给报名的人",
  "不要给我发送Telegram消息，帮我找会议室",
  "帮我预约8人会议室，稍后通过Telegram通知我",
  "Don't send a Telegram message, just find a meeting room",
  "Book a meeting room, then notify me on Telegram",
  "接入另一个应用",
  "断开日历连接",
  "Review the existing bookings and notify me if any need approval.",
  "Show all updates to the event schedule",
  "Send invitations to registered attendees",
  "Which rooms are taken?",
])("unrelated requests return to the agent during Telegram setup or review: %s", (text) => {
  for (const step of ["mode", "create", "claim", "prefs", "edit"]) {
    const active = step === "claim" ? pending : step === "prefs" || step === "edit" ? channel : undefined;
    expect(nextTelegramTurn({ ...base, bot: "iris", step, text }, { ...context, channel: active }), step).toEqual({
      bot: "iris",
      step: "pass",
    });
  }
});

test("personal notification choices still work as direct replies or explicit Telegram requests", () => {
  const reply = (text: string) => nextTelegramTurn({ ...base, step: "prefs", text }, { ...context, channel });
  expect(reply("只在需要审批时通知我")).toMatchObject({ step: "edit", notify: "review" });
  expect(reply("以后只推送审批提醒")).toMatchObject({ step: "edit", notify: "review" });
  expect(reply("我想收到全部通知")).toMatchObject({ step: "edit", notify: "all" });
  expect(reply("帮我把推送改成只回复吧")).toMatchObject({ step: "edit", notify: "reply" });
  expect(reply("接上其他助手")).toMatchObject({ step: "edit", targets: ["iris"] });
  expect(reply("接上 Iris，推送全部通知，关闭直接审批")).toMatchObject({
    step: "edit",
    routedBots: ["iris"],
    notify: "all",
    inlineApproval: false,
  });
  expect(reply("全部")).toMatchObject({ step: "edit", notify: "all" });
  expect(reply("仅回复")).toMatchObject({ step: "edit", notify: "reply" });
  expect(reply("Only replies, disable approvals")).toMatchObject({ step: "edit", notify: "reply", inlineApproval: false });
  expect(reply("Notify me only when approval is needed")).toMatchObject({ step: "edit", notify: "review" });
  expect(reply("把 Telegram 设置成只回复")).toMatchObject({ step: "edit", notify: "reply" });
  expect(reply("发给自己：全部活动都需要审批吗？")).toMatchObject({ step: "send", message: "全部活动都需要审批吗？" });
  expect(() => reply("123456:TEST_SECRET_NEVER_SEND")).toThrow();
});

test.each(["prefs", "edit"])("a clear self-addressed message still starts a review from %s", (step) => {
  for (const [text, message] of [
    ["Please send to myself: meeting starts", "meeting starts"],
    ["帮我把日程发给自己：明天", "明天"],
    ["给我发一条消息：明天", "明天"],
  ] as const) {
    expect(nextTelegramTurn({ ...base, bot: "iris", step, text }, { ...context, channel }), text).toEqual({
      bot: "iris",
      step: "send",
      card: "form",
      message,
    });
  }
});

test("city terms and setup commands in a message remain content on the personal binding", () => {
  const message = "城邦通知：明日系统将断开维护";
  const request = { ...base, bot: "iris", text: `发到 Telegram：${message}` };
  expect(nextTelegramTurn(request, context)).toEqual({ bot: "iris", step: "mode", message });
  expect(nextTelegramTurn(request, { ...context, channel })).toEqual({ bot: "iris", step: "send", card: "form", message });
  expect(nextTelegramTurn({ ...request, step: "compose", text: message }, { ...context, channel })).toEqual({
    bot: "iris",
    step: "send",
    card: "form",
    message,
  });
  expect(nextTelegramTurn({ ...request, text: "断开 Telegram" }, { ...context, channel })).toEqual({
    bot: "iris",
    step: "disconnect",
    card: "form",
  });
});

test("a personal message can resume after setup but gets a review card only after pairing", () => {
  const message = "明天 09:30 出发，通知 @Iris";
  for (const text of [
    `用 Telegram 给自己发条消息：${message}`,
    `给我发一条 Telegram 消息 ${message}`,
    `用 Telegram 发送给自己：${message}`,
    `Telegram 发消息给我：${message}`,
    `Telegram 发给自己 ${message}`,
    `发到 Telegram：${message}`,
    `Send me a Telegram message: ${message}`,
    `Send to Telegram: ${message}`,
  ]) {
    const request = { ...base, bot: "iris", text };
    expect(nextTelegramTurn(request, context), text).toEqual({ bot: "iris", step: "mode", message });
    expect(nextTelegramTurn(request, { ...context, channel: pending }), text).toEqual({
      bot: "iris",
      step: "claim",
      card: "tg_claim",
      message,
    });
    expect(nextTelegramTurn(request, { ...context, channel }), text).toEqual({ bot: "iris", step: "send", card: "form", message });
  }
  const blank = { ...base, bot: "iris", text: "帮我发条 Telegram 消息" };
  expect(nextTelegramTurn(blank, context)).toEqual({ bot: "iris", step: "missing" });
  expect(nextTelegramTurn(blank, { ...context, channel })).toEqual({ bot: "iris", step: "compose" });
  for (const text of [
    "用 Telegram 发个消息 我到家了",
    "发到 Telegram，我到家了",
    "给我发条 Telegram 消息我到家了",
    "发给自己：我到家了",
    "用 Iris 的 Telegram 发给我自己：我到家了",
  ]) {
    expect(nextTelegramTurn({ ...blank, step: "prefs", text }, { ...context, channel }), text).toEqual({
      bot: "iris",
      step: "send",
      card: "form",
      message: "我到家了",
    });
  }
});

test("an explicit different recipient cannot silently become an owner DM", () => {
  for (const text of [
    "用 Telegram 发给小王：明早见",
    "在 Telegram 给小王发条消息：明早见",
    "给自己的 Telegram 群发消息：明早见",
    "Telegram 发消息给 @other：明早见",
    "Telegram 发给我同事：明早见",
    "Telegram 发给我的朋友：明早见",
    "Send a Telegram message to Ada: Hello",
    "Send Ada a Telegram message: Hello",
    "Send to Telegram group: Hello",
  ]) {
    const request = { ...base, bot: "iris", text };
    for (const state of [context, { ...context, channel: pending }, { ...context, channel }]) {
      expect(nextTelegramTurn(request, state), text).toEqual({ bot: "iris", step: "recipient" });
    }
  }
});

test("saved credentials resume pairing or preferences instead of asking for another token", () => {
  for (const text of ["[redacted]", "我有令牌", "新建一个", "I have a token", "连接 Telegram", "有"]) {
    const request = { ...base, bot: "iris", step: "mode", text };
    expect(nextTelegramTurn(request, { ...context, channel: pending }), text).toEqual({ bot: "iris", step: "claim", card: "tg_claim" });
    expect(nextTelegramTurn(request, { ...context, channel }), text).toEqual({ bot: "iris", step: "prefs" });
  }
  const ask = { ...base, bot: "iris", step: "claim", text: "现在几点" };
  expect(nextTelegramTurn(ask, { ...context, channel: pending })).toEqual({ bot: "iris", step: "pass" });
  expect(nextTelegramTurn({ ...ask, text: "[redacted]" }, { ...context, channel: { ...pending, enabled: false } })).toEqual({
    bot: "iris",
    step: "paused",
  });
});
test("names stay deterministic, unique and valid including the fallback", () => {
  const names = telegramNames(base, context.owner);
  expect(names.slice(0, 4)).toEqual(["zcm_ada_bot", "zcm_ada_demos_bot", "ada_zcm_bot", "zcm_ada2_bot"]);
  expect(names.at(-1)).toMatch(/^zcm_ada_[a-z0-9]{4}_bot$/);
  expect(telegramNames({ ...base, bot: "iris" }, context.owner).slice(0, 2)).toEqual(["zcm_ada_iris_bot", "ada_iris_bot"]);
  for (const handle of ["", "0".repeat(60), "naïve", "名字"]) {
    const list = telegramNames({ ...base, handle }, context.owner);
    expect(list.every(validTelegramUsername)).toBe(true);
    expect(new Set(list).size).toBe(list.length);
    expect(list).toEqual(telegramNames({ ...base, handle }, context.owner));
  }
});
test("occupied usernames rotate on the same target and keep the edited label", () => {
  const start = { ...base, bot: "iris", text: "新建", step: "mode" };
  const turn = nextTelegramTurn(start, context);
  expect(turn).toMatchObject({ card: "tg_claim", display: "Iris · Pol", username: "zcm_ada_iris_bot" });
  const input = { ...start, step: "create", username: "zcm_ada_iris_bot", display: "Iris Desk", text: "重名了，换一个" };
  expect(nextTelegramTurn(input, context)).toMatchObject({
    bot: "iris",
    username: "ada_iris_bot",
    display: "Iris Desk",
    occupied: ["zcm_ada_iris_bot"],
  });
  expect(nextTelegramTurn({ ...input, text: "用户名改成 user_iris_bot" }, context).username).toEqual("user_iris_bot");
});

test("short answers, side questions and combined personal and city words keep the intended context", () => {
  expect(nextTelegramTurn({ ...base, bot: "iris", step: "scope", text: "个人私聊，不走城邦" }, context)).toEqual({
    bot: "iris",
    step: "mode",
  });
  expect(nextTelegramTurn({ ...base, step: "mode", text: "有了" }, context).card).toBe("secret_input");
  expect(nextTelegramTurn({ ...base, step: "mode", text: "帮我创建一份周报" }, context).step).toBe("pass");
  expect(nextTelegramTurn({ ...base, step: "mode", text: "我没有令牌" }, context).card).toBe("tg_claim");
  expect(nextTelegramTurn({ ...base, bot: "city", step: "mode", text: "现在几点" }, context).step).toBe("pass");
});
