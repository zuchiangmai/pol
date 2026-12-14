import { asArray, asObject } from "@pol/svc-kit";

const eventNoun = /活动|讲座|演讲|档案馆|课程|工作坊|\/archive\/e\/|\b(?:events?|talks?|sessions?|lectures?|workshops?|archive)\b/iu;
const materialNoun =
  /录音|音频|课件|幻灯片|演示文稿|图文|整理稿|转写|转录|素材|\b(?:recordings?|slides?|pptx?|audio|presentations?|transcripts?|decks?|recaps?)\b/iu;
const noStory =
  /(?:没(?:有)?|缺(?:少)?|尚未|没有|未|还差|只差|尚缺)[^。？！?\n]{0,18}(?:合成|图文|成稿|整理稿|文章)|(?:图文稿?|整理稿|文章)[^。？！?\n]{0,8}(?:缺失|还没|未完成)|\b(?:without|lacking|missing|no|not yet)\b.{0,24}\b(?:illustrated|article|story|recap|write[- ]?up)\b/iu;
const request =
  /(?:[请請](?:你)?|帮我|直接|开始|给我|替我|帮忙|然后|可以|就|再|并)(?:把|将)?[^。？!\n]{0,36}(?:整理|生成|起草|写|处理|制作|做|两(?:份|篇)?稿|两篇草稿)|(?:写成|做成|整理[成为]|生成|制作|起草|撰写|写|做).{0,10}(?:图文|整理稿|文章|双稿|两稿)|\b(?:write|draft|prepare|produce|create|make|turn|generate|go ahead)\b/iu;
const readOnly =
  /(?:只(?:要|列|看|问|查|检查)|不要|不用|不必|暂不|别|先不)(?:.{0,12})(?:写|做|整理|生成|处理|制作|列|候选|清单|盘点|起草)|不(?:写|做|整理|生成|处理|起草)|为什么|怎么|如何|研究一下|请问.*(?:能否|可以)|是否可以|先讨论|先分析|先不要|别急|(?:有没有|是否|有人|已经|谁).{0,16}(?:写过|做过|生成过|整理过|完成了)|(?:素材|材料|资料|活动|课件|录音)?(?:清单|列表|目录)|(?:只|仅)(?:要|做|写|生成)(?:一篇|一份)?(?:图文|整理稿)|\b(?:only list|(?:do not|don['’]t|never)\s+(?!publish|post|send|share)|no drafts?|how to|why|list of|only (?:a |the )?(?:story|manuscript))\b/iu;
const statusQuestion =
  /(?:有没有|是否|有无|有没|已经|谁)(?:人|为这场活动|帮忙|已经|在|给它|[ \t]){0,6}(?:写|出|做|生成|产出|整理|起草|完成|发布)[^。？！，,\n]{0,14}(?:图文|稿|文章)|(?:图文稿?|整理稿|文章)(?:(?:写好|完成|生成|有|做完|整理好)了?|了)[吗么没？?]|\b(?:has|have|was|were|is there|did)\b[^.?!\n]{0,50}\b(?:articles?|recaps?|drafts?|manuscripts?)\b/iu;
const reference =
  /这(?:个|场|次|份)|就它|这一个|该(?:场|活动|讲座)|刚才|上面|前面|刚刚|那一?场|\b(?:it|this(?: one)?|that (?:one|event|talk)|the selected (?:event|talk))\b/iu;
const shortRequest = /^(?:好[，, ]*|可以[，, ]*)?(?:请你?)?(?:(?:帮我|给我|直接|开始|替我)?(?:整理|处理)(?:一下)?|go ahead)[。！! .]*$/iu;
const editedArticle = /图文|整理稿|成稿|文章|\b(?:illustrated|manuscript|story|article|edited (?:talk|transcript))\b/iu;
const slidesAndTranscript =
  /逐页原文|(?:pptx?|课件|幻灯片|slides?|deck)\s*(?:[+＋&]|和|与|配上?|加上?|and|with)\s*(?:原始|逐字)?(?:转录|转写|逐字稿|transcript)/iu;
const pair = /双稿|[两兩](?:份|篇)?(?:草)?稿|\b(?:both|two) drafts?\b/iu;
const linkPattern = /\/archive\/e\/([a-zA-Z0-9_-]+)(?=[/?#\s.,;，。！？、；：）】」》)\]]|$)/giu;
const articleTitle =
  /((?:标题|题目)\s*(?:用|为|是|[:：])?|\b(?:title|headline)\s*:)\s*(?:《[^《》\r\n]{1,300}》|“[^“”\r\n]{1,300}”|"[^"\r\n]{1,300}")/giu;
const titleOnly =
  /(?:只|仅|单独|修改|调整|更改|改写|润色|优化|更换|重拟)[^。？！？，,；;\n]{0,24}(?:标题|题目)|(?:改|起|取|拟|写|换)(?:个|一个|一下|好|两个)?(?:标题|题目)|\b(?:(?:only|just|edit|change|replace|rewrite|suggest|update)\b[^.?!,;\n]{0,30}\b(?:titles?|headlines?)|(?:titles?|headlines?) (?:only|for (?:the )?(?:two|both)))\b/iu;
const holdDrafts = /(?:不|别|勿|无需|不用|不要|不必)(?:再|先|开始)?(?:出稿|动笔|成文|开写|合成\s*[图圖]文稿)/u;
const reviewOnlyClause =
  /(^|[，。；！,;!\n])\s*(?:(?:先|暂时)?(?:不要|不用|不必|别|不)(?:对外|公开)?(?:发布|發[佈布]|外发|发帖|发出去)|(?:仅|只)(?:保留|留|存为|存|保存)草稿)\s*(?=$|[，。；！,;!\n])/gu;
const noSyntheticImages =
  /(^|[，。；！,;!.\n])\s*(?:[请請]?(?:不要|不用|不必|别|別|勿|不)(?:生成|合成)(?:[或和、](?:生成|合成))?(?:[图圖]片|配[图圖]|照片|插[图圖])|(?:please )?(?:do not|don['’]t|never) (?:generate|synthesize)(?: or (?:generate|synthesize))? (?:images|pictures|photos))\s*(?=$|[，。；！,;!.\n])/giu;
const archiveInquiry =
  /请问|[吗么呢谁哪]|能否|能不能|可否|是否|有无|已经|何时|多少|(?:能|可以)(?:在|用|合成|生成)|盘点|列出|看看|查一下|检查|只[查列看问]|讨论|说明|解释|暂停|取消|停止|算了|(?:不|没|别|勿|无需)[^，。；！,;!\n]{0,24}(?:合成|生成|整理|写|制作|动笔|出稿)|\b(?:how|what|when|where|which|who|can|could|would|should|does|did|check|list|show|find|explain|stop|cancel|without|only one|just one)\b/iu;
const composeAction =
  /(?:合成|生成)\s*(?:中文|英文)?[图圖]文稿|\b(?:create|prepare|make|generate|compose) (?:a |the )?slide transcript\b/iu;
const archiveStory =
  /(?:整理成|制作|做成|写成)\s*(?:中文|英文)?[图圖]文稿|\b(?:create|prepare|make|generate|compose) (?:an? |the )?illustrated article\b/iu;

function composeInArchive(text: string, linked: boolean) {
  if (archiveInquiry.test(text) || noStory.test(text)) return false;
  if (linked && composeAction.test(text)) return true;
  return (
    /档案馆|檔案館|\barchive\b/iu.test(text) &&
    /[录錄]音|音[频頻]|\b(?:recording|audio)\b/iu.test(text) &&
    /[课課]件|幻[灯燈]片|演示文稿|\b(?:slides?|pptx?|deck|presentation)\b/iu.test(text) &&
    (composeAction.test(text) || archiveStory.test(text))
  );
}

export function recentEvent(events: readonly { kind: string; data: string }[]) {
  const rows = new Map<string, string>();
  for (const e of [...events].reverse()) {
    if (e.kind === "user" || e.kind === "steer") break;
    if (e.kind !== "tool_result") continue;
    let data: ReturnType<typeof asObject>;
    try {
      data = asObject(JSON.parse(e.data));
    } catch {
      continue;
    }
    if (data?.tool !== "event_materials") continue;
    const result = asObject(data.result);
    if (!result || typeof result.total !== "number") return;
    const checks = typeof result.accessCheckCount === "number" ? result.accessCheckCount : 0;
    if (result.total + checks !== 1) return;
    const row = asObject(asArray(checks ? result.accessChecks : result.items)?.[0]);
    if (
      !row ||
      typeof row.path !== "string" ||
      typeof row.session !== "string" ||
      row.article !== "missing" ||
      (row.ready !== true && row.status !== "check_access")
    )
      return;
    const slug = eventRequest(row.path).slug;
    if (slug) rows.set(row.session, slug);
  }
  if (rows.size !== 1) return;
  for (const [session, slug] of rows) return { session, slug };
  return;
}

export function eventRequest(ask: string) {
  const text = ask.replace(/^>.*$/gm, "").trim();
  const withoutTitle = text.replace(articleTitle, "$1 ");
  const links = new Set([...withoutTitle.matchAll(linkPattern)].map((m) => m[1]));
  const slug = links.size === 1 ? [...links][0] : undefined;
  const instruction = withoutTitle
    .replace(/https?:\/\/[^\s，。！？、；：）】」》,;)]+|\/archive\/e\/[a-zA-Z0-9_-]+(?:[?#][^\s，。！？、；：）】」》,;)]+)?/giu, " ")
    .replace(reviewOnlyClause, "$1")
    .replace(noSyntheticImages, "$1");
  const intent = instruction.replace(/^[\s，。！？、；：,;:]+|[\s，。！？、；：,;:]+$/gu, "").trim();
  const article = withoutTitle !== text || editedArticle.test(intent);
  const source = slidesAndTranscript.exec(intent);
  const before = source ? intent.slice(0, source.index) : "";
  const after = source ? intent.slice(source.index + source[0].length).trim() : "";
  const listedTogether =
    (editedArticle.test(before) && /(?:[、，,＋+&]|和|及|与|以及|\band)\s*$/iu.test(before)) ||
    (editedArticle.test(after) &&
      (/^(?:[，,]\s*)?(?:[＋+&]|和|及|与|以及|再|另|and\b)/iu.test(after) ||
        /^[、，,]\s*(?:整理稿|图文|文章|成稿|(?:an? )?(?:edited |illustrated )?article\b)/iu.test(after)));
  const both = pair.test(intent) || listedTogether || (/\bboth\b/iu.test(intent) && !/\bboth\b/iu.test(before));
  const missingOnly = noStory.test(intent) && (!!slug || eventNoun.test(intent) || materialNoun.test(intent));
  const inventory = missingOnly || ((!!slug || eventNoun.test(intent)) && materialNoun.test(intent));
  const organize = intent.split(/[，。；！,;!\n]/u).some((part) => shortRequest.test(part.trim()));
  const action =
    (organize && (shortRequest.test(intent) || materialNoun.test(intent) || reference.test(intent))) ||
    /^(?:整理|做|写)(?:这|那|成|一下)|(?:就这场|就这个|这场|这个|该活动)[^。？！?\n]{0,8}(?:整理|处理)(?:一下)?[。！! ]*$/iu.test(intent);
  const guard = intent
    .replaceAll("請問", "请问")
    .replaceAll("標題", "标题")
    .replaceAll("題目", "题目")
    .replaceAll("動筆", "动笔")
    .replaceAll("無需", "无需")
    .replaceAll("開", "开")
    .replaceAll("僅", "仅")
    .replaceAll("為什麼", "为什么")
    .replaceAll("怎麼", "怎么")
    .replaceAll("已經", "已经")
    .replaceAll("寫", "写")
    .replaceAll("檢查", "检查")
    .replaceAll("嗎", "吗")
    .replaceAll("沒", "没")
    .replaceAll("別", "别")
    .replaceAll("暫", "暂");
  const archive = !/[?？]/u.test(instruction) && composeInArchive(guard, !!slug);
  const followup = reference.test(intent) || shortRequest.test(intent) || both || archive;
  const writing = (!article || both) && (action || ((both || /\brecap\b/iu.test(intent)) && request.test(intent)));
  const draft =
    links.size <= 1 &&
    !titleOnly.test(guard) &&
    !holdDrafts.test(guard) &&
    !readOnly.test(guard) &&
    !statusQuestion.test(guard) &&
    (archive || writing) &&
    (!!slug || followup || (inventory && (missingOnly || /录音|音频|recording|audio/iu.test(intent))));
  const period = /昨天|昨晚|昨日|\b(?:yesterday|last night)\b/iu.test(intent)
    ? "yesterday"
    : /这周|本周|这个星期|\bthis week\b/iu.test(intent)
      ? "week"
      : /今天|\btoday\b/iu.test(intent)
        ? "today"
        : /上周|上个星期|\blast week\b/iu.test(intent)
          ? "lastWeek"
          : undefined;
  const title =
    period === "yesterday" && !slug
      ? /(?:昨天|昨晚|昨日)的?\s*[《「“]?([^」”》，。！？、；,;!?\n]+)/u
          .exec(intent)?.[1]
          ?.replace(/整理[成为]逐页原文.*$/u, "")
          .trim()
      : undefined;
  return { slug, missingOnly, inventory, draft, period, followup, title, withoutTitle };
}

export function inPeriod(start: number, now: number, period: string | undefined, tz?: string) {
  if (!period) return true;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    return false;
  }
  const day = (n: number) => {
    const fields = fmt.formatToParts(n);
    const get = (k: string) => Number(fields.find((f) => f.type === k)?.value);
    return Date.UTC(get("year"), get("month") - 1, get("day"));
  };
  const today = day(now),
    event = day(start);
  if (period === "today") return event === today;
  if (period === "yesterday") return today - event === 86_400_000;
  const delta = (today - event) / 86_400_000 - ((new Date(today).getUTCDay() + 6) % 7);
  return period === "lastWeek" ? delta > 0 && delta <= 7 : delta <= 0 && delta > -7;
}
