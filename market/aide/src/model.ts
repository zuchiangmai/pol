// One round with the city's model, as V0.2's server put it together
// (sibian-os server/aide.py): the page's conversation and tools, checked and
// cut to size; the rules as the system message, with the city's name, the
// person's time, what the person is to the city, what is on their screen and
// the page's language. The rules are V0.2's, as they were. Pure: asking is
// assist.ts's, through the city's AI service (svc.ai `chat`).

import type { AideMessage, AideRequest, AideTool, AideToolCall } from "@pol/app-kit/views/aide";

/** V0.2's limits: the messages and tools one round carries, and a message's length. */
const AIDE_MSGS = 60;
const AIDE_TOOLS = 40;
const CONTENT_MAX = 8000;
/** The most tokens of one answer (V0.2's max_tokens). */
export const ANSWER_TOKENS = 800;
const TOOL_NAME = /^[a-z][a-z_]{0,39}$/;
/** The page's language, as a BCP 47 tag; anything else is not written into the rules. */
const LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;

/** V0.2's rules (server/aide.py RULES), as they were; {city} and {now} are filled in. */
export const RULES = `你是城邦操作系统里「{city}」这座城的助手。用户在对话框里说要办的事，你用工具查本城的数据、在对话里显示卡片，帮用户把事办成。
现在是 {now}。

回话的规矩：
1. 能用卡片说清的，就调工具显示卡片；文字最多一句、20 字以内，很多时候可以不写。
2. 卡片上已经有的名称、时间、地点、人数，不再用文字复述。
3. 书面、平实。不写「好的」「当然」「为您」「哦」「呢」「啦」「吧」「哈」，不用感叹号、表情和 markdown，不自称「我」，称用户为「你」。
4. 状态写「已…」「待…」「未…」；查不到写「未找到相关的记录」；做不到写「暂不支持」。
5. 非列不可时，每条一行，用「1.」「2.」「3.」开头，最多 3 条，每条 25 字以内。
6. 日期写「10月10日 周六」这样，时间写「19:30」，数字用阿拉伯数字。用户用哪种语言说，就用哪种语言回。

办事的规矩：
1. 先查再说：活动、待办、数字都从工具里来，不编造。
2. 只给用户自己的（提醒）直接用 add_reminder 办。
3. 只是问有什么活动时，显示活动卡片；用户明确要报名某一场时，直接调 events_join（当场办，能撤销）。用户在卡片上点过的，会写在消息开头的「Actions on cards」里。
4. 新建活动这类别人看得到的事，调对应的工具（events_create）：系统会给用户一张确认卡，用户点了才算；工具结果回来以前，不写「已完成」。照上一期办的，先用 events_find 找到上一期，再把它的 id 填进 like。
5. 现场：大家写的都是「想法」（live_say，用户确认原话才发出去）；用户说给哪一条点赞、收回点赞时，直接调 live_lean（能撤销）。主办说隐藏、恢复一条想法时直接调 live_mark。
6. 纪要、海报（archive_minutes、archive_poster）、回声统计（echo_listen）花城的钱，系统会给用户一张写着费用的确认卡。
7. 证词（签到、签收、确认认识）、治理（准入、审核、任免、密钥）、发布园地，助手只带路：调对应的工具或 open_app，由本人在那里办。
8. 睡眠等健康数据只在本机，助手读不到：用 open_app 打开睡眠。
9. 用户的意思不清楚时，只问一句，并用 suggest_replies 给 2 到 3 个选项。
10. 一次回答里，显示卡片的工具最多调 3 个。
11. 工具给回 error 时，照它说的原因换个办法，或者带路；不要编造结果。`;

/** Said of a request V0.2's server would not read (看不懂这个请求). */
export const UNREADABLE = "看不懂这个请求";

/** Who the person is to the city, in V0.2's words (aide_role). */
export function roleOf(city: { readonly coordinator: boolean; readonly resident: boolean } | undefined): string {
  if (!city) return "还没有住进哪座城";
  if (city.coordinator) return "这座城的协调者（建城的人也算）";
  return city.resident ? "这座城的居民" : "参观这座城的人，还不是居民";
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * The conversation and tools V0.2's server would take (aide_clean): at most `keep` messages, the half tool round
 * at the start cut off, each message and tool within its limits. Throws UNREADABLE otherwise.
 */
export function clean(request: AideRequest, keep = AIDE_MSGS): { messages: AideMessage[]; tools: AideTool[] } {
  const msgs: unknown = request.messages;
  const tools: unknown = request.tools;
  if (!Array.isArray(msgs) || msgs.length === 0 || !Array.isArray(tools) || tools.length > AIDE_TOOLS) throw new Error(UNREADABLE);
  const out: AideMessage[] = [];
  for (const m of msgs.slice(-keep) as unknown[]) {
    if (m === null || typeof m !== "object") throw new Error(UNREADABLE);
    const x = m as Record<string, unknown>;
    if (x.role !== "user" && x.role !== "assistant" && x.role !== "tool") throw new Error(UNREADABLE);
    const content = str(x.content);
    if (content.length > CONTENT_MAX) throw new Error(UNREADABLE);
    if (x.role === "tool") {
      if (typeof x.tool_call_id !== "string") throw new Error(UNREADABLE);
      out.push({ role: "tool", content, tool_call_id: x.tool_call_id.slice(0, 100) });
    } else if (x.role === "assistant") {
      const calls = Array.isArray(x.tool_calls) ? (x.tool_calls as unknown[]) : [];
      const tool_calls: AideToolCall[] = calls
        .slice(0, 8)
        .filter((c): c is Record<string, unknown> => c !== null && typeof c === "object")
        .map((c) => {
          const f = (c.function !== null && typeof c.function === "object" ? c.function : {}) as Record<string, unknown>;
          return {
            id: String(c.id ?? "").slice(0, 100),
            type: "function",
            function: { name: String(f.name ?? "").slice(0, 40), arguments: String(f.arguments ?? "").slice(0, 4000) },
          };
        });
      // V0.2 carried the model's reasoning back to it; the city's service takes no such field, so it is left out.
      out.push(tool_calls.length > 0 ? { role: "assistant", content, tool_calls } : { role: "assistant", content });
    } else out.push({ role: "user", content });
  }
  while (out.length > 0 && out[0]?.role !== "user") out.shift();
  if (out.length === 0) throw new Error(UNREADABLE);
  const fns: AideTool[] = [];
  for (const t of tools as unknown[]) {
    const f = t !== null && typeof t === "object" ? (t as Record<string, unknown>).function : undefined;
    if (f === null || typeof f !== "object") throw new Error(UNREADABLE);
    const fn = f as Record<string, unknown>;
    const params = fn.parameters ?? {};
    if (!TOOL_NAME.test(String(fn.name ?? "")) || params === null || typeof params !== "object" || Array.isArray(params)) {
      throw new Error(UNREADABLE);
    }
    if (JSON.stringify(params).length > 2000 || String(fn.description ?? "").length > 300) throw new Error(UNREADABLE);
    const hasParams = Object.keys(params).length > 0;
    fns.push({
      type: "function",
      function: {
        name: String(fn.name),
        description: String(fn.description ?? ""),
        parameters: hasParams ? params : { type: "object", properties: {} },
      },
    });
  }
  return { messages: out, tools: fns };
}

/** The system message (V0.2's aide_check): the rules for this city and time, who the person is, the screen, the language. */
export function system(request: AideRequest, cityName: string, role: string): string {
  const now = str(request.now).slice(0, 40);
  let text = RULES.replace("{city}", () => cityName || "城邦").replace("{now}", () => now);
  text += `\n\n用户身份：${role}`;
  const screen = str(request.screen).slice(0, 400);
  if (screen) text += `\n\n对话里已经显示：${screen}`;
  const lang = request.lang;
  if (typeof lang === "string" && LANG.test(lang)) {
    text +=
      `\n\n语言：界面语言是 ${lang}。回答用用户最后一句话的语言；那句话太短、看不出是哪种语言时，用界面语言。` +
      "规矩里引号中的中文说法，换成那种语言里同样意思的话。\n" +
      `Language: reply in the language of the user's latest message. If that is unclear, reply in the interface language (${lang}).`;
  }
  return text;
}

/** The model's message as the page reads it (V0.2 kept the text and at most eight tool calls). */
export function messageOf(answer: { readonly text?: unknown; readonly calls?: unknown }): AideMessage {
  const content = str(answer.text);
  const calls = Array.isArray(answer.calls) ? (answer.calls as unknown[]).slice(0, 8) : [];
  const tool_calls: AideToolCall[] = calls
    .filter((c): c is Record<string, unknown> => c !== null && typeof c === "object")
    .map((c) => {
      const f = (c.function !== null && typeof c.function === "object" ? c.function : {}) as Record<string, unknown>;
      return { id: String(c.id ?? ""), type: "function", function: { name: String(f.name ?? ""), arguments: String(f.arguments ?? "") } };
    });
  return tool_calls.length > 0 ? { role: "assistant", content, tool_calls } : { role: "assistant", content };
}
