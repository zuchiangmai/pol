import { actionErrorOf } from "@pol/contract/outcome";
import { malformed, notYet } from "@pol/contract/refusal";
import { NO_IDENTITY, NO_MATCH, NO_PLC, sentenceOf, serviceSentenceOf } from "@pol/device";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { bootL10n } from "../src/locale/l10n/load.ts";
import { sayError, sentence } from "../src/said/index.ts";
import { applyLanguages } from "../src/words.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

beforeAll(async () => {
  await bootL10n();
});

afterAll(async () => {
  await applyLanguages(["en"]);
});

const LINK: ReadonlyArray<readonly [string, string, string, string]> = [
  ["offline", "没有联网。", "You’re offline.", "오프라인 상태입니다."],
  ["timeout", "本城的主机没有及时回答。", "The city’s server didn’t respond in time.", "도시의 서버가 제시간에 응답하지 않았습니다."],
  [
    "busy",
    "本城的主机现在忙，稍后会自动再试。",
    "The city’s server is busy. It will try again automatically.",
    "도시의 서버가 혼잡합니다. 자동으로 다시 시도합니다.",
  ],
  [
    "stale",
    "城的记录刚刚变了，请再试一次。",
    "The city’s records just changed. Try again.",
    "도시의 기록이 방금 변경되었습니다. 다시 시도하세요.",
  ],
  [
    "full",
    "你在本城的空间用完了。",
    "You’ve used up your storage in this city.",
    "이 도시에서 사용할 수 있는 저장 공간을 모두 사용했습니다.",
  ],
  ["big", "内容太大，本城不收。", "This is too large for the city to accept.", "너무 커서 도시에서 받아들일 수 없습니다."],
  ["auth", "要先登录。", "Sign in first.", "먼저 로그인하세요."],
  [
    "unregistered",
    "身份未注册。这一步要先重新注册。",
    "This identity isn’t registered. Register it again first.",
    "이 신원은 등록되어 있지 않습니다. 먼저 다시 등록하세요.",
  ],
  [
    "registering",
    "正在 PLC 注册，请稍后再试。",
    "Registering with PLC. Try again in a moment.",
    "PLC에 등록하는 중입니다. 잠시 후 다시 시도하세요.",
  ],
  [
    "bad",
    "这一条不合格，本城不收。",
    "This entry isn’t valid, so the city won’t accept it.",
    "이 항목은 유효하지 않으므로 도시에서 받아들이지 않습니다.",
  ],
  ["deny", "本城不接受这一条。", "The city doesn’t accept this entry.", "도시에서 이 항목을 받아들이지 않습니다."],
  ["closed", "这座城已关闭，只能查看。", "This city is closed and can only be viewed.", "이 도시는 닫혀 있어 보기만 할 수 있습니다."],
  ["none", "本城没有这一项。", "The city doesn’t offer this.", "도시에서 이 기능을 제공하지 않습니다."],
  ["broken", "这里出了问题。", "Something went wrong here.", "여기에서 문제가 발생했습니다."],
];

const REGISTRATION: ReadonlyArray<readonly [string, string, string, string]> = [
  [NO_MATCH, "恢复密钥不匹配", "The recovery key doesn’t match.", "복구 키가 일치하지 않습니다."],
  [
    NO_PLC,
    "无法连接到 PLC。这一步需要联网。",
    "Can’t connect to PLC. This step needs an internet connection.",
    "PLC에 연결할 수 없습니다. 이 단계에는 인터넷 연결이 필요합니다.",
  ],
  [NO_IDENTITY, "要先登录。", "Sign in first.", "먼저 로그인하세요."],
];

const shown = (message: string): string => (sayError("events", new Error(message)) as Error).message;

test("each word the device's link says is the same sentence in every language", async () => {
  for (const [lang, at] of [
    ["zh-Hans", 1],
    ["en", 2],
    ["ko", 3],
  ] as const) {
    await applyLanguages([lang]);
    for (const row of LINK) expect(shown(sentenceOf(row[0])), `${row[0]} in ${lang}`).toBe(row[at]);
  }
});

test("the registration refusals and a fault an action reports read the same in every language", async () => {
  for (const [lang, at] of [
    ["zh-Hans", 1],
    ["en", 2],
    ["ko", 3],
  ] as const) {
    await applyLanguages([lang]);
    for (const row of REGISTRATION) expect(shown(row[0]), `${row[1]} in ${lang}`).toBe(row[at]);
    const fault = actionErrorOf(new Error("boom"));
    expect(sentence("events", fault.messageKey, fault.messageValues)).toBe(LINK[13]?.[at]);
  }
});

test("a city service's used-up allowance is its own sentence in every language", async () => {
  for (const [lang, said] of [
    ["zh-Hans", "这项服务的用量已达上限，请稍后再试。"],
    ["zh-Hant", "這項服務的用量已達上限，請稍後再試。"],
    ["en", "This service has reached its usage limit. Try again later."],
    ["ko", "이 서비스의 사용 한도에 도달했습니다. 나중에 다시 시도하세요."],
  ] as const) {
    await applyLanguages([lang]);
    expect(shown(serviceSentenceOf("full")), lang).toBe(said);
    expect(shown(serviceSentenceOf("busy")), lang).toBe(shown(sentenceOf("busy")));
  }
});

test("what is not done yet and a value of the wrong shape read the same in every language", async () => {
  for (const [lang, yet, shape] of [
    ["zh-Hans", "暂不支持此操作", "内容格式不正确"],
    ["en", "This action isn’t supported yet.", "The content isn’t in the right format."],
    ["ko", "이 작업은 아직 지원되지 않습니다.", "내용의 형식이 올바르지 않습니다."],
  ] as const) {
    await applyLanguages([lang]);
    expect((sayError("events", notYet("a step not carried yet")) as Error).message, lang).toBe(yet);
    expect((sayError("events", malformed("not a ev/event body")) as Error).message, lang).toBe(shape);
  }
});
