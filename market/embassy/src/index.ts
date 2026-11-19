// 大使馆: a city's residents, invitations and offices, by specs/city.md.
// It signs two record types, both written to the city:
//
//   city/role    { who, kind, ok }: an admission, an appointment or dismissal,
//                a vote about a coordinator, giving up an office, leaving.
//                Written once, after the chain's last record (`prev`).
//   city/invite  { hash }: the SHA-256 of an invitation's secret; removed to
//                withdraw it.
//
// Offices are judged by @pol/zu's cityState over the chain this app reads
// itself (src/town.ts): a control is drawn only when the folded state says
// the record would take effect, and a record the rules give no effect to
// changes nothing that is shown.
//
// Signing asks nothing in a dialog (zumind 0142). The steps that weigh the
// most (leaving, giving up the coordinator's office, a vote about a
// coordinator) take a second press on the page itself, under a line that says
// what follows.

import { type AppContext, ago, definePage, type Grants, newKey, PAGE_SERVICES, type Page, ui } from "@pol/app-kit";
import { INVITE_TYPE, type Proposal, ROLE_TYPE, type Role, sha256, toHex } from "@pol/zu";
import { embassyOf, KEYED, SECRET_TYPE } from "./api.ts";
import { ASK_TYPE } from "./card.ts";
import {
  type Act,
  admit,
  appoint,
  holders,
  leave,
  mayInvite,
  needed,
  openProposals,
  outstanding,
  ROLES,
  readTown,
  resign,
  rolesOf,
  type Town,
  vote,
  waiting,
} from "./town.ts";

export const name = "embassy";
// The city's keyed services, for a coordinator's 主机 section (api.ts `keys`): absent where the host offers none.
export const inject = { required: [...PAGE_SERVICES, "random", "data"], optional: KEYED } as const;
// The secret of an invitation opened here stays on this device (ctx.data), so its link can be shown again (V0.2 kept it in its scratch).
export const grants: Grants = { keys: { types: [ROLE_TYPE, INVITE_TYPE, ASK_TYPE] }, data: { read: [SECRET_TYPE], write: [SECRET_TYPE] } };

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "random" | "data", (typeof KEYED)[number]>;

interface State {
  town: Town | undefined;
  /** The code of the invitation just made: `<its CID>.<its secret in hex>`, as 护照 takes it. Kept nowhere else. */
  made: string | undefined;
  /** A weighty step waiting for its second press, on the page it was asked on. */
  asking: { path: string; label: string; note: string; act: Act; tone: "accent" | "bad" } | undefined;
}

const OFFICE: Record<Role, string> = { coordinator: "协调者", curator: "策展人", inviter: "邀请人" };

export function apply(ctx: Ctx): void {
  // Where the page draws views (packages/ui), 大使馆 is V0.2's embassy; elsewhere it is the page below.
  ctx.slots.show("embassy", embassyOf(ctx));

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    if (city.did !== "") page.set({ town: await readTown(ctx.store, city.did) });
  };

  /** Signs what `act` works out from the chain as it is now, after its last record; signs again once when the chain moved on. */
  const sign = (page: Page<State>, act: Act): void =>
    page.run(async () => {
      const { did, me } = ctx.city.now();
      for (let attempt = 0; ; attempt++) {
        const town = await readTown(ctx.store, did);
        const now = ctx.clock.now();
        const signing = me === undefined ? undefined : act(town, me, now);
        if (!signing) {
          page.set({ town });
          throw new Error("城的记录变了，这一步现在做不了。");
        }
        const { who, kind, ok } = signing.body;
        const last = town.chain.at(-1)?.cid;
        try {
          await ctx.store.write({
            type: ROLE_TYPE,
            key: newKey(now, `${kind}${ok}${who}`),
            to: did,
            body: { who, kind, ok },
            prev: [...(last ? [last] : []), ...signing.acts],
          });
          break;
        } catch (err) {
          if (attempt > 0 || !(err instanceof Error && "word" in err && err.word === "stale")) throw err;
        }
      }
      await load(page);
    });

  const here = (page: Page<State>): string => page.path.join("/");
  const asking = (page: Page<State>): State["asking"] => (page.state.asking?.path === here(page) ? page.state.asking : undefined);
  /**
   * A button for `act`, drawn only when the rules give the record effect.
   * With `weighs`, a line saying what follows, the first press signs nothing:
   * the page asks under that line, and the second press signs.
   */
  const doing = (
    page: Page<State>,
    town: Town,
    label: string,
    act: Act,
    options: ui.ButtonOptions & { readonly weighs?: string } = {},
  ): ui.View => {
    const { me } = ctx.city.now();
    if (me === undefined || !act(town, me, ctx.clock.now())) return null;
    const { weighs, ...button } = options;
    const press =
      weighs === undefined
        ? () => sign(page, act)
        : () => page.set({ asking: { path: here(page), label, note: weighs, act, tone: button.tone === "bad" ? "bad" : "accent" } });
    return ui.button(label, press, { ...button, disabled: page.busy || asking(page) !== undefined });
  };

  /** The second press of a weighty step, drawn on the page in place of a dialog over it. */
  const asked = (page: Page<State>): ui.View => {
    const step = asking(page);
    if (!step) return null;
    const drop = (): void => page.set({ asking: undefined });
    const yes = (): void => {
      drop();
      sign(page, step.act);
    };
    return ui.section(
      `${step.label}？`,
      ui.note(step.note, step.tone === "bad" ? "warn" : "plain"),
      ui.actions(ui.button(step.label, yes, { tone: step.tone, disabled: page.busy }), ui.button("取消", drop, { tone: "ghost" })),
    );
  };

  /** Whether `me` is the city's only coordinator. */
  const alone = (town: Town, me: string): boolean => {
    const coordinators = holders(town, "coordinator");
    return coordinators.length === 1 && coordinators[0] === me;
  };
  const stranded = (town: Town): string => {
    const { me } = ctx.city.now();
    return me !== undefined && alone(town, me) ? "本城将没有协调者。" : "";
  };
  /** What follows from a vote about a coordinator: whom it is about, and whether this signature settles it. */
  const voteNote = (town: Town, who: string, ok: boolean): string => {
    const open = openProposals(town, ctx.clock.now()).find((p) => p.who === who && p.ok === ok);
    const need = open ? needed(open) : Math.floor(holders(town, "coordinator").length / 2) + 1;
    const mine = (open?.votes.size ?? 0) + 1;
    const about = ok ? `任命 ${ui.short(who)} 为协调者。` : `免去 ${ui.short(who)} 的协调者。`;
    return `${about}${mine >= need ? "签名后立即生效。" : `需要 ${need} 票，签名后是第 ${mine} 票。`}`;
  };

  const chips = (town: Town, did: string): ui.View =>
    rolesOf(town, did).map((r) => ui.chip(OFFICE[r], r === "coordinator" ? "accent" : "plain"));

  const proposalRow = (page: Page<State>, town: Town, p: Proposal): ui.View =>
    ui.row({
      title: [ui.who(p.who), p.ok ? " 任协调者" : " 免去协调者"],
      sub: `${p.votes.size} / ${needed(p)} 票 · 赞成：${[...p.votes].map(ui.short).join("、")} · ${ago(p.at, ctx.clock.now(), ctx.clock.zone())}`,
      end: doing(page, town, "赞成", vote(p.who, p.ok), { tone: "accent", small: true, weighs: voteNote(town, p.who, p.ok) }),
    });

  const overview = (page: Page<State>, town: Town): ui.View => {
    const city = ctx.city.now();
    const now = ctx.clock.now();
    const residents = [...town.state.residents];
    const joins = waiting(town);
    const proposals = openProposals(town, now);
    return ui.page(
      {
        title: "大使馆",
        sub: city.label,
        actions: [
          ui.button("刷新", () => page.reload(), { tone: "ghost", disabled: page.busy }),
          city.me !== undefined &&
            mayInvite(town, city.me) &&
            ui.button("邀请", () => page.go("invite"), { tone: "accent", icon: "i-plus" }),
        ],
      },
      ui.stats(ui.stat(residents.length, "居民"), ...ROLES.map((role) => ui.stat(holders(town, role).length, OFFICE[role]))),
      asked(page),
      joins.length > 0 &&
        ui.section(
          "等待准入",
          ui.list(
            ...joins.map((join) =>
              ui.row({
                title: ui.who(join.header.by),
                sub: ago(Number(join.header.at), now, ctx.clock.zone()),
                end: doing(page, town, "准入", admit(join.header.by), { tone: "accent", small: true }),
              }),
            ),
          ),
        ),
      proposals.length > 0 && ui.section("提议", ui.list(...proposals.map((p) => proposalRow(page, town, p)))),
      ui.section(
        "居民",
        residents.length === 0
          ? ui.empty(page.busy ? "正在读取…" : "还没有居民。")
          : ui.list(...residents.map((did) => ui.row({ title: ui.who(did), end: chips(town, did), onClick: () => page.go(`p/${did}`) }))),
      ),
    );
  };

  const person = (page: Page<State>, town: Town, did: string): ui.View => {
    const resident = town.state.residents.has(did);
    const held = rolesOf(town, did);
    const open = openProposals(town, ctx.clock.now()).filter((p) => p.who === did);
    const buttons =
      did === ctx.city.now().me
        ? [
            ...held.map((role) =>
              doing(
                page,
                town,
                `辞去${OFFICE[role]}`,
                resign(role),
                role === "coordinator" ? { weighs: `辞去后不再准入和任免。${stranded(town)}` } : {},
              ),
            ),
            doing(page, town, "离开本城", leave, { tone: "bad", weighs: `离开后不再是居民，职务同时结束。${stranded(town)}` }),
          ]
        : [
            doing(page, town, "准入", admit(did), { tone: "accent" }),
            ...(["curator", "inviter"] as const).flatMap((kind) => [
              doing(page, town, `任命${OFFICE[kind]}`, appoint(did, kind, true)),
              doing(page, town, `免去${OFFICE[kind]}`, appoint(did, kind, false)),
            ]),
            ...[true, false].map((ok) =>
              doing(page, town, open.some((p) => p.ok === ok) ? "赞成" : ok ? "提议任命协调者" : "提议免去协调者", vote(did, ok), {
                weighs: voteNote(town, did, ok),
              }),
            ),
          ];
    return ui.page(
      { title: resident ? "居民" : "不是居民", sub: did, back: () => page.go("") },
      ui.facts(["人", ui.who(did)], ["职务", held.length > 0 ? chips(town, did) : "无"]),
      open.length > 0 && ui.section("提议", ui.list(...open.map((p) => proposalRow(page, town, p)))),
      asking(page) ? asked(page) : buttons.some((b) => b !== null) && ui.actions(...buttons),
    );
  };

  /** Opens an invitation: signs the hash of a secret, and shows the code once. */
  const invite = (page: Page<State>): void =>
    page.run(async () => {
      const { did, me } = ctx.city.now();
      const town = await readTown(ctx.store, did);
      if (me === undefined || !mayInvite(town, me)) throw new Error("只有邀请人和协调者能邀请。");
      const now = ctx.clock.now();
      // 32 bytes from the kernel: the hash is public, so the secret must not be guessable.
      const secret = ctx.random.bytes(32);
      const key = newKey(now, me);
      await ctx.store.write({ type: INVITE_TYPE, key, to: did, body: { hash: sha256(secret) } });
      const [written] = await ctx.store.query({ to: did, type: INVITE_TYPE, by: me, key });
      if (!written) throw new Error("邀请已签出，但没有读回来。");
      page.set({ made: `${written.cid}.${toHex(secret)}` });
      await load(page);
    });

  const invites = (page: Page<State>, town: Town): ui.View => {
    const { me } = ctx.city.now();
    const { made } = page.state;
    const back = (): void => {
      page.set({ made: undefined });
      page.go("");
    };
    if (me === undefined || !mayInvite(town, me)) return ui.page({ title: "邀请", back }, ui.empty("只有邀请人和协调者能邀请。"));
    const list = outstanding(town);
    return ui.page(
      { title: "邀请", sub: "一份邀请准入一个人", back },
      ui.form(
        ui.actions(ui.button("开邀请", () => invite(page), { tone: "accent", disabled: page.busy })),
        made !== undefined &&
          ui.field(
            "邀请码",
            ui.input(made, () => {}),
            "只显示这一次。交给受邀的人，在护照里填。",
          ),
      ),
      ui.section(
        "还没用的邀请",
        list.length === 0
          ? ui.empty("没有。")
          : ui.list(
              ...list.map((inv) =>
                ui.row({
                  title: ui.who(inv.header.by),
                  sub: ago(Number(inv.header.at), ctx.clock.now(), ctx.clock.zone()),
                  end:
                    inv.header.by === me &&
                    ui.button(
                      "撤回",
                      () =>
                        page.run(async () => {
                          await ctx.store.remove({ type: INVITE_TYPE, key: inv.header.key, to: town.did });
                          await load(page);
                        }),
                      { tone: "ghost", small: true, disabled: page.busy },
                    ),
                }),
              ),
            ),
      ),
    );
  };

  definePage<State>(ctx, {
    state: { town: undefined, made: undefined, asking: undefined },
    load,
    render: (page) => {
      // A step asked on another page stops waiting once the person has been elsewhere, however they got there.
      if (page.state.asking && page.state.asking.path !== here(page)) page.set({ asking: undefined });
      const { town } = page.state;
      if (!town) return ui.page({ title: "大使馆" }, ui.empty(page.busy ? "正在读取…" : "没有读到城的记录。"));
      if (page.path[0] === "p" && page.path.length > 1) return person(page, town, page.path.slice(1).join("/"));
      if (page.path[0] === "invite") return invites(page, town);
      return overview(page, town);
    },
  });
}
