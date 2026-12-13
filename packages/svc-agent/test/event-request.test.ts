import { expect, test } from "vitest";
import { eventRequest, inPeriod, recentEvent } from "../src/event-request.ts";

const path = "/archive/e/talk-0123456789";
test.each([
  "用这场活动的PPT和录音，在档案馆合成图文稿",
  "把这场的录音和 PPT 整理成图文稿，放进 Archive",
  "用录音、幻灯片和现场照片在档案馆生成图文稿。不要发布。",
  "請把這場的錄音和課件整理成圖文稿，放進檔案館。",
  "Create a slide transcript in Archive for this event using its recording and slides.",
  "Use the recording and slides to prepare an illustrated article for Archive.",
])("uses the selected event for explicit Archive composition: %s", (ask) => {
  expect(eventRequest(ask)).toMatchObject({ draft: true, followup: true });
  expect(eventRequest(`https://example.org${path}?view=materials，${ask}`)).toMatchObject({ draft: true, slug: "talk-0123456789" });
});

test("a single Archive link identifies the source for its compose action", () => {
  for (const ask of ["合成图文稿", "请生成图文稿。", "帮我合成图文稿，先不要发布。", "Create a slide transcript."]) {
    expect(eventRequest(`${path} ${ask}`), ask).toMatchObject({ draft: true, slug: "talk-0123456789" });
    expect(eventRequest(`${path} /archive/e/other-talk-aaaa123456 ${ask}`).draft, ask).toBe(false);
    expect(eventRequest(ask).draft, ask).toBe(false);
  }
});

test("a constraint on synthetic images preserves the draft request and every independent stop", () => {
  const pair = "请生成 PPT＋转录和中文整理稿两份草稿。";
  for (const limit of ["不生成或合成图片。", "不要生成图片。", "请勿合成照片。", "Do not generate or synthesize images."]) {
    expect(eventRequest(pair + limit).draft, limit).toBe(true);
    expect(eventRequest(`${path} ${pair}${limit}先不要写稿。`).draft, limit).toBe(false);
    expect(eventRequest(`${path} ${pair}别出稿。${limit}`).draft, limit).toBe(false);
    expect(eventRequest(`${path} ${pair}${limit}先别合成图文稿。`).draft, limit).toBe(false);
  }
  for (const limit of ["不生成或合成图片和稿件", "不要生成文章或合成照片", "Do not generate images or drafts."])
    expect(eventRequest(`${path} ${pair}${limit}`).draft, limit).toBe(false);
});

test.each([
  "用这场活动的 PPT 和录音，在档案馆合成图文稿吗？",
  "只盘点这场的录音和 PPT，先不要在档案馆合成图文稿。",
  "为什么没有用这场的录音和 PPT 在档案馆合成图文稿？",
  "查一下这场活动的 PPT 和录音是否已经在档案馆合成图文稿",
  "列出这周哪些活动有录音和 PPT 可以在档案馆合成图文稿",
  "只查素材，先不合成图文稿",
  "只看这场的 PPT 和录音，档案馆可以合成图文稿",
  "告诉我在哪个菜单合成图文稿",
  "“合成图文稿”这个按钮有什么用",
  "请说明生成图文稿的前提",
  "帮我看看合成图文稿的进度",
  "这场活动能在档案馆合成图文稿",
  "合成图文稿后还能修改吗",
  "合成图文稿。算了，取消",
  "请不要合成图文稿",
  "暂不生成图文稿，先盘点",
  "已经合成图文稿了",
  "谁能合成图文稿？",
  "先讨论怎么生成图文稿",
  "请只写一篇图文稿，用这场的录音和 PPT，放进 Archive。",
  "把这场活动的 PPT 和录音整理成图文稿，放进 Archive。先不要出稿。",
  "Can Archive create a slide transcript from this event's recording and slides?",
  "List events with slides and recordings that could create a slide transcript in Archive.",
  "Don't create a slide transcript in Archive using this event's recording and slides.",
  "How do I create a slide transcript in Archive with slides and audio?",
  "Does Archive create a slide transcript automatically",
  "Check whether we can create a slide transcript for this event",
  "Create a slide transcript. Actually, stop.",
  "Create only one illustrated article for Archive using its recording and slides.",
])("keeps questions, inventories, vetoes and single articles out of Archive composition: %s", (ask) => {
  expect(eventRequest(ask).draft).toBe(false);
  expect(eventRequest(`${path} ${ask}`).draft).toBe(false);
});

test("a quoted article title cannot request or veto a paired draft", () => {
  for (const brief of [
    "请生成 PPT＋转录和中文整理稿两份草稿。标题用《睡够了，为什么还有时差？》。不要发布。",
    "请按录音与课件做两份草稿，标题为“为什么睡够了还会打瞌睡？”",
    'Prepare both drafts. Title: "Why are we still sleepy?"',
    'Prepare both drafts with slides and transcript. Title: "Why sleep?"',
  ]) {
    expect(eventRequest(`${path}\n${brief}`), brief).toMatchObject({ draft: true, slug: "talk-0123456789" });
  }
  expect(eventRequest(`${path} /archive/e/other-talk-aaaa123456 请做两份草稿，标题用《为什么困？》。`).draft).toBe(false);
  expect(eventRequest(`请做两份草稿，标题用《${path}》。`).slug).toBeUndefined();
  for (const text of [
    "标题用《帮我做两份草稿》",
    "请帮我整理标题《为什么要睡觉？》",
    "请只改两篇草稿的标题为《为什么困？》",
    "请做两份草稿。标题为《为什么睡觉？》。不要出稿。",
    "请给两份稿写个标题，标题用《为什么困？》。",
    'Please write only the title for both drafts. Title: "Why sleep?"',
    'Change the titles of both drafts. Title: "Why sleep?"',
    'Use both the slides and transcript to write one article. Title: "Why sleep?"',
    "请帮我整理，标题为《为什么困？》，仅修改标题。",
    "只改标题，帮我整理这场活动的标题《怎么记录？》。",
    "只看素材，标题用《为什么要睡觉？》。",
    'Go ahead. Title: "Why are we still sleepy?"',
    "请生成两份草稿。标题用《为什么睡够了还会困？》。先不要写。",
    "请解释为什么没有写两份草稿。标题用《早餐时间》。",
    'Prepare both drafts. Title: "Why sleep?" Do not write any drafts.',
    'Title: "Please prepare both drafts"',
    "请帮我整理这场活动的素材清单，标题用《为什么要规律作息？》。",
    "这场活动已经有整理稿了吗？标题用《为什么要规律作息？》。",
  ]) {
    expect(eventRequest(`${path}\n${text}`).draft, text).toBe(false);
  }
});

test("event card checks and short posts stay separate from an explicit pair in each chat language", () => {
  for (const note of [
    "Only list the latest public materials for this event. Don’t write or publish anything.",
    "只整理这场活动最新的公开素材清单。不要写稿或发布。",
    "只整理這場活動最新的公開素材清單。不要寫稿或發佈。",
    "請不要生成兩份稿，僅檢查素材。",
    "這場活動已經生成兩份稿了嗎？",
    "請問怎麼生成兩份稿？",
    "請先別寫兩份稿。",
    "請生成兩份稿，但先別動筆。",
    "請生成兩份稿，僅修改標題。",
    "请只用这场活动中能核实的公开素材，写一篇附来源的活动短文。缺少信息先问我，不要发布。",
    "Write a short article with sources using only verified public materials from this event. Ask me for missing details. Don’t publish.",
    "Write a short article with sources introducing the original public article for this event. Ask me if you can’t find it. Don’t edit the original or publish anything.",
    "请根据这场活动已有的公开文章，写一篇附来源的简介。找不到原文先问我，不要改动原文或发布。",
  ])
    expect(eventRequest(`${note}\n${path}`).draft, note).toBe(false);
  for (const note of [
    "Check the latest public materials for this event and prepare two drafts. Pair slides with the timed transcript and write an illustrated article with sources. Don’t publish.",
    "请核对这场活动最新的公开素材，生成两份稿。把 PPT 和带时间点的原始转录对应起来，再写一篇带配图和来源的整理稿。先不要发布。",
    "請核對這場活動最新的公開素材，生成兩份稿。把 PPT 和帶時間點的原始轉錄對應起來，再寫一篇帶配圖和來源的整理稿。先不要發佈。",
    "請核對這場活動最新的公開素材，生成兩份稿。先不要發布。",
  ])
    expect(eventRequest(`${note}\n${path}`), note).toMatchObject({ draft: true, slug: "talk-0123456789" });
});

test("inventory and questions do not start a writing job", () => {
  for (const text of [
    "这场讲座有没有写过图文稿？",
    "请检查这场活动有没有写图文稿？",
    "请问这场活动写好图文稿了吗？",
    "只检查，别写稿，也不发出去",
    "请帮我整理，先不要生成文章",
    "请帮我整理文件名，不要发布",
    "看看这场是否生成了整理稿",
    "请问已经出图文稿了吗？",
    "帮我整理一下，先别写任何稿件",
    "这个活动，帮我整理一下录音的文件名",
    "请帮我整理资料目录，别生成图文",
    "Has someone already prepared an article for this talk?",
    "请帮我整理这场活动的素材清单",
    "帮我看看这场活动的录音和课件，别写稿",
    "能不能重新转录这场活动的录音",
    "为什么没有生成图文稿？",
    "帮我整理活动清单",
    "只要一篇图文稿",
    "请帮我写一封邮件",
    "Do not write any drafts",
    "Has anyone written a recap?",
    "Can you list what is missing?",
    "Please prepare a list of the missing slides",
    "查下活动资料，不要生成任何草稿",
    "只整理录音，不写文章",
    "请帮我把演讲翻译成英文",
    "有没有人整理过这场？",
  ]) {
    expect(eventRequest(`${text} ${path}`).draft, text).toBe(false);
  }
  expect(eventRequest(`请帮我整理 ${path} /archive/e/another-bcde000000`).draft).toBe(false);
  expect(eventRequest(`> 请整理 ${path}\n这句话什么意思`).draft).toBe(false);
});
test("two names for one illustrated article never trigger the paired event workflow", () => {
  for (const ask of [
    "请根据这场活动写整理稿，也就是图文稿",
    "帮我写图文稿和整理稿",
    "帮我把这场演讲的录音和课件整理成一篇整理稿",
    "用 PPT 和转录写成一篇整理稿",
    "请帮我根据这场活动的PPT和转录，写成一篇整理稿。",
    "帮我结合录音和 PPT 与转录写一篇图文稿",
    "Using the slides and transcript, write an illustrated article.",
    "Use both slides and transcript to write an illustrated article.",
    "Write one article using both the slides and transcript.",
    "Turn slides and transcript into an illustrated article.",
    "这场活动只需要图文稿",
    "Prepare one edited article for this talk.",
  ]) {
    expect(eventRequest(ask).draft, ask).toBe(false);
    expect(eventRequest(`${ask} ${path}`).draft, ask).toBe(false);
  }
});

test("an explicit pair or a clear reference can use the immediately preceding selection", () => {
  for (const ask of [
    "Draft both for this event. Do not publish.",
    "就这场，给我两篇草稿",
    "可以，生成PPT＋转录和整理稿，不要发布",
    "请帮我生成整理稿和 PPT＋转录。",
    "请做 PPT＋转录、整理稿。",
    "Prepare an edited article and slides + transcript.",
    "就这个，帮我整理",
    "这个活动，帮我整理，现在有了PPT资料，也有录音。",
    "帮我整理，不要发布。",
    "帮我整理，先不要对外发帖",
    "帮我整理一下，只留草稿",
    "这场能帮我写PPT＋转录和整理稿吗？",
    "就这场，帮我整理一下，课件和录音都有了。",
    "帮我处理",
    "帮我整理",
    "go ahead",
    "请根据上面的活动写PPT＋转录和整理稿",
    "好，写两稿",
    "Do this one, prepare Slides + Transcript and an Edited Article",
  ]) {
    expect(eventRequest(ask), ask).toMatchObject({ draft: true, followup: true });
  }
  for (const text of [
    `https://example.org${path}，帮我做PPT＋转录和整理稿`,
    `https://example.org${path}，帮我整理，不要发布。`,
    `https://example.org${path}；帮我整理一下，只保留草稿。`,
    `https://example.org${path}；先不要发布，帮我生成PPT＋转录和整理稿。`,
    `https://example.org${path}，帮我整理，现在 PPT 资料和录音都有了。`,
    `https://example.org${path}?view=talk。请帮我整理一下`,
    `帮我整理一下，课件和录音都有了。 ${path}`,
  ]) {
    expect(eventRequest(text), text).toMatchObject({ draft: true, slug: "talk-0123456789" });
  }
  expect(eventRequest(`请帮我整理 ${path}`)).toMatchObject({ draft: true, slug: "talk-0123456789" });
  expect(eventRequest(`${path} 帮我做PPT＋转录和整理稿，不要发出去`).draft).toBe(true);
  expect(eventRequest("本周哪些活动有录音和课件，但还缺图文稿？")).toMatchObject({
    draft: false,
    inventory: true,
    missingOnly: true,
    period: "week",
  });
});
test("last night's named workshop requests both formats only when the user asks for both", () => {
  expect(eventRequest("把昨晚社区花园工作坊整理为逐页原文和一篇图文回顾，各一份，只要草稿。")).toMatchObject({
    draft: true,
    period: "yesterday",
    title: "社区花园工作坊",
  });
  expect(eventRequest("把昨晚的社区花园工作坊逐页原文整理为一篇图文回顾。").draft).toBe(false);
  expect(eventRequest("请问昨晚社区花园工作坊是否已经整理为逐页原文和图文回顾？").draft).toBe(false);
  const request = "整理昨晚的社区花园工作坊。把 PPT 配上转录，再写一篇图文稿。先别发。";
  expect(eventRequest(request)).toMatchObject({ draft: true, inventory: true, period: "yesterday", title: "社区花园工作坊" });
  expect(eventRequest("整理昨晚的社区花园工作坊。用 PPT 和转录写成一篇图文稿。").draft).toBe(false);
  expect(eventRequest("只查昨天的活动有没有 PPT 和转录、整理稿，不用写。").draft).toBe(false);
  expect(eventRequest("Which workshops had recordings yesterday?")).toMatchObject({ draft: false, inventory: true, period: "yesterday" });
});
test("only a unique, actionable host lookup in the last turn can bind a reference", () => {
  const result = (overrides = {}, total = 1) => ({
    kind: "tool_result",
    data: JSON.stringify({
      tool: "event_materials",
      result: { total, items: [{ session: "abc", path, ready: true, article: "missing", ...overrides }] },
    }),
  });
  expect(recentEvent([result()])).toEqual({ session: "abc", slug: "talk-0123456789" });
  const links = (accessCheckCount: number, total = 0) => ({
    kind: "tool_result",
    data: JSON.stringify({
      tool: "event_materials",
      result: {
        total,
        accessCheckCount,
        items: [],
        accessChecks: [{ session: "linked", path, ready: false, status: "check_access", article: "missing" }],
      },
    }),
  });
  expect(recentEvent([links(1)])).toEqual({ session: "linked", slug: "talk-0123456789" });
  expect(recentEvent([links(2)])).toBeUndefined();
  expect(recentEvent([links(1, 1)])).toBeUndefined();
  for (const values of [
    [result({ article: "published" })],
    [result({}, 2)],
    [{ ...result(), kind: "assistant" }],
    [result(), { kind: "user", data: "next" }],
    [result(), result({ session: "xyz" })],
    [result({ ready: false })],
    [{ kind: "tool_result", data: "not json" }],
  ])
    expect(recentEvent(values)).toBeUndefined();
});
test("periods use calendar days in the event zone across a week boundary", () => {
  const now = Date.parse("2025-06-01T23:00:00Z");
  const before = now - 2 * 3600000;
  expect(inPeriod(before, now, "week", "UTC")).toBe(true);
  expect(inPeriod(before, now, "week", "Europe/Berlin")).toBe(false);
  expect(inPeriod(before, now, "lastWeek", "Europe/Berlin")).toBe(true);
  expect(inPeriod(before, now, "yesterday", "Europe/Berlin")).toBe(true);
  expect(inPeriod(before, now, "yesterday", "UTC")).toBe(false);
  expect(inPeriod(before, now, "today", "bad-zone")).toBe(false);
});
