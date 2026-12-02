import { checkUnit } from "@pol/app-kit";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { cardBookUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";

const signers = new Map<string, ReturnType<typeof secretKeySigner>>();
function signerOf(did: string) {
  let got = signers.get(did);
  if (!got) {
    got = secretKeySigner(randomSecretKey());
    signers.set(did, got);
  }
  return got;
}

async function held(input: {
  readonly by?: string;
  readonly to?: string;
  readonly type: string;
  readonly key: string;
  readonly at: number;
  readonly body: ValueMap;
}): Promise<HeldRecord> {
  const by = input.by ?? ADA;
  const bCid = bodyCid(input.body);
  const header = await signRecord(
    {
      by,
      to: input.to ?? CITY,
      type: input.type,
      key: input.key,
      at: input.at,
      body: bCid,
    },
    signerOf(by),
  );
  return {
    cid: recordCid(header),
    header,
    body: input.body,
  };
}

test("cardBookUnit satisfies permutation invariance, retraction, and unrelated record isolation", async () => {
  const unit = cardBookUnit(CITY);
  const batches: HeldRecord[][] = [
    [
      await held({ by: ADA, type: "garden/name", key: "ada", at: 100, body: {} }),
      await held({
        by: ADA,
        type: "site/card",
        key: "card",
        at: 200,
        body: {
          name: "阿达",
          bio: "活动发起人",
          links: [
            { kind: "telegram", label: "Telegram", url: "https://t.me/ada_cm", value: "@ada_cm" },
            { kind: "wechat", label: "微信", url: "", value: "ada_wx_2026" },
          ],
        },
      }),
    ],
    [
      await held({
        by: ADA,
        type: "site/card",
        key: "card",
        at: 300,
        body: {
          name: "Ada Lovelace",
          bio: "清迈共居协调者",
          links: [{ kind: "email", label: "邮箱", url: "mailto:ada@zuzalu.org", value: "ada@zuzalu.org" }],
        },
      }),
      await held({ by: BOB, type: "garden/name", key: "bob", at: 250, body: {} }),
    ],
    [await held({ by: ADA, type: "site/index", key: "site", at: 400, body: { kind: "static", pages: [] } })],
  ];
  const unrelated: HeldRecord[] = [
    await held({ by: ADA, to: "did:zu:other", type: "site/card", key: "card", at: 999, body: { name: "他城", bio: "", links: [] } }),
    await held({ by: ADA, type: "ev/event", key: "ev-1", at: 500, body: { title: "Tea" } }),
  ];

  checkUnit(unit, batches.flat(), unrelated);

  let state = unit.init();
  for (const batch of batches) {
    for (const rec of batch) state = unit.apply(state, rec);
  }
  const snap = unit.view(state);
  expect(snap.people.get(ADA)).toMatchObject({
    name: "Ada Lovelace",
    handle: "ada",
    bio: "清迈共居协调者",
    hasGarden: true,
  });
  expect(snap.people.get(BOB)).toMatchObject({
    name: "bob",
    handle: "bob",
    hasGarden: false,
  });
});
