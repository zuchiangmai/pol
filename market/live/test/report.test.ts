import { readLivePack } from "@pol/app-kit";
import { expect, test } from "vitest";
import type { LiveEvent, Thought, ViewDoc } from "../src/model.ts";
import { aboutPrompt, buildLivePack, cleanAbout, livePackBytes } from "../src/report.ts";

const EVENT: LiveEvent = {
  id: "did:zu:host~talk",
  title: "周三社区夜话",
  start: 1_764_417_600_000,
  end: 1_764_423_000_000,
  tz: "Asia/Bangkok",
  place: "客厅",
  polis: "did:zu:city",
  scope: "public",
  review: "ok",
  state: "ended",
  hosts: ["did:zu:host"],
  mods: [],
  going: 0,
  approved: 0,
  here: 0,
  amGoing: false,
  amApproved: false,
  amHere: false,
  canWrite: false,
  checkin: true,
  live: true,
};

function thought(id: string, by: string, text: string, likes: string[], at: number, own = true): Thought {
  return {
    id,
    by,
    at,
    text,
    likes: new Set(likes),
    ups: likes.length,
    state: "open",
    own,
    anon: own,
    pending: false,
  };
}

test("buildLivePack groups stances when >= 8 people participate, deduplicates consensus from loose quotes, and encodes deterministically", () => {
  const people = Array.from({ length: 10 }, (_, i) => `did:zu:p${i}`);
  const open: Thought[] = [
    thought("did:zu:p0~qaaaaaa1", people[0] ?? "", "先把周三固定共学跑起来", people.slice(0, 10), 1000),
    thought("did:zu:p1~qbbbbbb2", people[1] ?? "", "退掉二楼整租降低固定成本", people.slice(0, 5), 2000),
    thought("did:zu:p2~qcccccc3", people[2] ?? "", "省下房租补贴晚餐", people.slice(1, 4), 3000),
    thought("did:zu:p5~qdddddd4", people[5] ?? "", "二楼改成按月认领工位", people.slice(5, 9), 4000),
    thought("did:zu:p8~qeeeeee5", people[8] ?? "", "门禁能否改成居民护照扫码？", [people[8] ?? ""], 5000),
  ];
  const view: ViewDoc = {
    t: 6000,
    n: 5,
    agree: "qaaaaaa1",
    views: [
      { id: 1, slot: 0, name: "只留一楼", say: "控制淡季固定支出", of: ["qaaaaaa1", "qbbbbbb2", "qcccccc3"] },
      { id: 2, slot: 1, name: "认领二楼工位", say: "凑够八席即可续租", of: ["qdddddd4"] },
    ],
  };

  const pack = buildLivePack(EVENT, open, view, 9000);
  expect(pack.people).toBe(10);
  expect(pack.says).toBe(5);
  expect(pack.agreeId).toBe("did:zu:p0~qaaaaaa1");
  expect(pack.views.map((v) => [v.name, v.quoteIds])).toEqual([
    ["只留一楼", ["did:zu:p1~qbbbbbb2", "did:zu:p2~qcccccc3"]],
    ["认领二楼工位", ["did:zu:p5~qdddddd4"]],
  ]);
  expect(pack.looseIds).toEqual(["did:zu:p8~qeeeeee5"]);
  expect(pack.quotes.every((q) => q.anon === true && q.by === "")).toBe(true);
  expect(readLivePack(livePackBytes(pack))).toEqual(pack);
});

test("buildLivePack preserves author DID on named quotes while stripping it on anonymous quotes", () => {
  const open: Thought[] = [
    thought("did:zu:city~anon1111", "z6Mkanonseat", "匿名意见", [], 1000, true),
    thought("did:zu:ada~named222", "did:zu:ada", "署名建议", [], 2000, false),
  ];
  const pack = buildLivePack(EVENT, open, null, 3000);
  expect(pack.quotes).toEqual([
    { id: "did:zu:city~anon1111", by: "", at: 1000, text: "匿名意见", ups: 0, anon: true },
    { id: "did:zu:ada~named222", by: "did:zu:ada", at: 2000, text: "署名建议", ups: 0 },
  ]);
});

test("buildLivePack omits artificial stance splits when fewer than 8 people participate", () => {
  const open: Thought[] = [
    thought("did:zu:a~s11111111", "did:zu:a", "第一条想法", ["did:zu:a", "did:zu:b"], 1000),
    thought("did:zu:b~s22222222", "did:zu:b", "第二条想法", ["did:zu:c"], 2000),
  ];
  const view: ViewDoc = {
    t: 3000,
    n: 2,
    agree: "s11111111",
    views: [{ id: 1, slot: 0, name: "分群一", say: "人少不强拆", of: ["s11111111", "s22222222"] }],
  };
  const pack = buildLivePack(EVENT, open, view, 4000);
  expect(pack.people).toBe(3);
  expect(pack.views).toEqual([]);
  expect(pack.agreeId).toBeUndefined();
  expect(pack.looseIds).toEqual(["did:zu:a~s11111111", "did:zu:b~s22222222"]);

  const messages = aboutPrompt(EVENT.title, pack);
  expect(messages).toHaveLength(2);
  expect(cleanAbout('  "围绕空间续租与周三共学的现场讨论。" \n第二行 ')).toBe("围绕空间续租与周三共学的现场讨论。");
});

test("the stored pack carries replies and marks, and its loose list excludes sidelined thoughts", () => {
  const root = thought("did:zu:a~root0000", "did:zu:a", "Main thought", [], 1000);
  const reply = {
    ...thought("did:zu:b~reply000", "did:zu:b", "Same thought", [], 2000),
    re: root.id,
    mark: "dup" as const,
    dupOf: root.id,
  };
  const off = thought("did:zu:b~chat0000", "did:zu:b", "Chatter", [], 3000);
  const marked = { ...thought("did:zu:b~marked00", "did:zu:b", "Off topic", [], 4000), mark: "off" as const };
  const pack = buildLivePack(EVENT, [marked, off, reply, root], { t: 5000, n: 4, agree: "", views: [], off: ["chat0000"] }, 6000);
  expect(pack.looseIds).toEqual([root.id]);
  expect(JSON.parse(new TextDecoder().decode(livePackBytes(pack))).quotes).toMatchObject([
    { id: root.id },
    { id: reply.id, re: root.id, mark: "dup", dupOf: root.id },
    { id: off.id },
    { id: marked.id, mark: "off" },
  ]);
});
