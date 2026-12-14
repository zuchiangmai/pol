import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import { normalizeAccountInput } from "../src/identity.ts";
import * as echo from "../src/index.ts";
import type { EchoDomain, EchoModel } from "../src/model.ts";

const CITY = "did:web:city.example";
const COORD = "did:web:coord.example";
const ALICE = "did:web:alice.example";
const BOB = "did:web:bob.example";
const CAROL = "did:web:carol.example";
const NOW = 1_700_000_000_000;

describe("echo standard account identifiers, multi-account profiles, role delegation, and community graph", () => {
  test("normalizes centralized, federated, WeChat __biz/gh_, and link-only Instagram accounts to RFC 7565 acct: and Schema.org sameAs", () => {
    const ig = normalizeAccountInput("https://www.instagram.com/zuzalulongevitycnx/");
    expect(ig.handle).toMatchObject({
      pf: "ins",
      handle: "zuzalulongevitycnx",
      acct: "acct:zuzalulongevitycnx@instagram.com",
      url: "https://www.instagram.com/zuzalulongevitycnx",
      mode: "link_only",
    });
    expect(ig.domain).toBeUndefined();

    const masto = normalizeAccountInput("https://mastodon.social/@alice");
    expect(masto.handle).toMatchObject({
      pf: "mastodon",
      handle: "alice@mastodon.social",
      acct: "acct:alice@mastodon.social",
      url: "https://mastodon.social/@alice",
    });

    const bsky = normalizeAccountInput("https://bsky.app/profile/zuchiangmai.bsky.social");
    expect(bsky.handle).toMatchObject({
      pf: "bsky",
      handle: "zuchiangmai.bsky.social",
      acct: "acct:zuchiangmai.bsky.social@bsky.social",
      url: "https://bsky.app/profile/zuchiangmai.bsky.social",
    });

    const wxArticle = normalizeAccountInput(
      "https://mp.weixin.qq.com/s?__biz=Mzg4MDkxMDAyNg==&mid=2247486204&idx=1&sn=7f0534bb0d7eb6ba909633d51bc3ca06&scene=126",
    );
    expect(wxArticle.handle).toMatchObject({
      pf: "wx",
      handle: "biz-3880910026",
      acct: "acct:biz-3880910026@mp.weixin.qq.com",
      id: "Mzg4MDkxMDAyNg==",
      url: "https://mp.weixin.qq.com/mp/profile_ext?action=home&__biz=Mzg4MDkxMDAyNg==#wechat_redirect",
    });
  });

  test("any resident can build a multi-account profile, delegate tracking to stewards or roles, soft-delete it, and query the People graph + domain.echo", async () => {
    let startedBy = "";
    const aliceDev = start(echo, {
      me: ALICE,
      city: CITY,
      roles: [],
      residents: [COORD, ALICE, BOB, CAROL],
      now: NOW,
      services: {
        echo: async (call, input) => {
          if (call === "start") {
            startedBy = String(input.event);
            return {
              job: {
                event: String(input.event),
                state: "done",
                at: NOW,
                calls: 1,
                max: 10,
                found: 0,
                kept: 0,
                unsure: 0,
                excluded: 0,
                channels: [],
                items: [],
              },
            };
          }
          return { channels: [], providers: [], caps: { run: 30, month: 300 }, usage: { month: "2026-11", calls: 0 } };
        },
      },
    });
    try {
      aliceDev.office("coordinator", [COORD]);
      aliceDev.seed(BOB, {
        type: "site/card",
        key: "main",
        to: CITY,
        at: NOW,
        body: {
          name: "Bob Builder",
          bio: "Longevity researcher",
          links: [{ kind: "github", label: "GitHub", url: "https://github.com/bobbuilder", value: "bobbuilder" }],
        },
      });
      await aliceDev.settle();

      const model = aliceDev.model<EchoModel>("echo");
      const created = await unwrapOutcome(
        model.commands.saveWatch.run({
          kind: "creator",
          title: "Longevity Guild",
          roleLabel: "Organization",
          handles: [
            { pf: "x", handle: "4seasDeSoc", acct: "acct:4seasdesoc@x.com", url: "https://x.com/4seasDeSoc" },
            { pf: "x", handle: "ZuChiangMai", acct: "acct:zuchiangmai@x.com", url: "https://x.com/ZuChiangMai" },
            {
              pf: "ins",
              handle: "zuzalulongevitycnx",
              acct: "acct:zuzalulongevitycnx@instagram.com",
              url: "https://www.instagram.com/zuzalulongevitycnx",
              mode: "link_only",
            },
          ],
          stewards: [BOB],
          stewardRoles: ["curator"],
          terms: ["Longevity Guild", "biomarkers"],
        }),
      );
      expect(created.id).toBeTruthy();

      aliceDev.seed(COORD, {
        type: "echo/mention",
        key: "x:5001",
        to: CITY,
        at: NOW + 100,
        body: {
          of: "other-watch",
          targets: [created.id, "other-watch"],
          url: "https://x.com/4seasDeSoc/status/5001",
          pf: "x",
          at: NOW + 100,
          author: "4seasDeSoc",
          role: "own",
          title: "Biomarkers session recap",
          quote: "Measuring biological age together",
          via: "search",
          ai: "y",
          snaps: [
            {
              at: NOW + 100,
              views: 2500,
              n: [
                ["like", 40],
                ["save", 12],
              ],
            },
          ],
        },
      });
      aliceDev.seed(COORD, {
        type: "echo/mention",
        key: "x:5002",
        to: CITY,
        at: NOW + 200,
        body: {
          of: created.id,
          targets: [created.id],
          url: "https://x.com/ext_researcher/status/5002",
          pf: "x",
          at: NOW + 200,
          author: "ext_researcher",
          role: "person",
          quote: "Loved the biomarkers session by @4seasDeSoc!",
          replyTo: "x:5001",
          via: "search",
          ai: "u",
          snaps: [{ at: NOW + 200, n: [["like", 5]] }],
        },
      });
      await aliceDev.settle();

      const bobDev = start(echo, {
        me: BOB,
        city: CITY,
        roles: [],
        residents: [COORD, ALICE, BOB, CAROL],
        now: NOW + 500,
        services: {
          echo: async (call, input) => {
            if (call === "start") {
              startedBy = `bob:${String(input.event)}`;
              return {
                job: {
                  event: String(input.event),
                  state: "done",
                  at: NOW + 500,
                  calls: 1,
                  max: 10,
                  found: 0,
                  kept: 0,
                  unsure: 0,
                  excluded: 0,
                  channels: [],
                  items: [],
                },
              };
            }
            return { channels: [], providers: [], caps: { run: 30, month: 300 }, usage: { month: "2026-11", calls: 0 } };
          },
        },
      });
      for (const r of aliceDev.records()) {
        const b = r.body;
        if (r.header.body !== null && b !== undefined && typeof b === "object" && !Array.isArray(b) && !(b instanceof Uint8Array)) {
          bobDev.seed(r.header.by, {
            type: r.header.type,
            key: r.header.key,
            to: r.header.to ?? CITY,
            at: Number(r.header.at),
            body: b,
          });
        }
      }
      await bobDev.settle();
      const bobModel = bobDev.model<EchoModel>("echo");
      expect(bobModel.sources.echo.getSnapshot().watchReports.get(created.id)?.canManage).toBe(true);

      await unwrapOutcome(bobModel.commands.judge.run({ target: created.id, keys: ["x:5002"], verdict: "y" }));
      await unwrapOutcome(bobModel.commands.listen.run({ target: created.id, maxCalls: 10 }));
      expect(startedBy).toBe(`bob:${created.id}`);
      bobDev.dispose();

      await unwrapOutcome(
        model.commands.bindIdentity.run({
          acct: "acct:ext_researcher@x.com",
          actorDid: CAROL,
          url: "https://x.com/ext_researcher",
        }),
      );
      await aliceDev.settle();

      const peopleRes = await unwrapOutcome(model.commands.people.run({ limit: 10 }));
      expect(peopleRes.items.some((p: { did?: string }) => p.did === BOB)).toBe(true);
      expect(peopleRes.items.some((p: { did?: string }) => p.did === CAROL)).toBe(true);

      const domainEcho = (aliceDev.ctx as unknown as { "domain.echo"?: EchoDomain })["domain.echo"];
      expect(domainEcho).toBeDefined();
      const graphSnap = domainEcho?.graph.getSnapshot();
      expect(graphSnap?.accountsByDid[BOB]?.some((a) => a.acct === "acct:bobbuilder@github.com")).toBe(true);
      expect(graphSnap?.accountsByDid[CAROL]?.some((a) => a.acct === "acct:ext_researcher@x.com")).toBe(true);

      const topics = model.sources.echo.getSnapshot().topics ?? [];
      expect(topics.every((tp) => tp.title.toLowerCase() !== "longevity guild")).toBe(true);

      const delCmd = model.commands.deleteWatch;
      expect(delCmd.confirm).toBe(true);
      await unwrapOutcome(delCmd.run({ target: created.id }));
      await aliceDev.settle();
      expect(model.sources.echo.getSnapshot().watchReports.has(created.id)).toBe(false);
    } finally {
      aliceDev.dispose();
    }
  });
});
