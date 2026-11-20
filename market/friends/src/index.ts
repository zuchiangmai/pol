// 友人: the people I met in person. Knowing someone is a link/know record I
// sign to the city, its key the other person's DID and its body empty; 忘记
// removes mine. Two people are friends when each has signed one naming the
// other, so nobody becomes my friend by signing alone: a record counts only
// as its signer's half, and that is judged here, where the records are read.
//
// Record types: link/know (by me, to the city; key: the other person's DID;
// body: optionally `where`, the place we met, as V0.2's halves say it).
// Kept on this device only, through ctx.data: name/pet (key: their DID,
// value { name }), the name I give a friend. It is never signed.
//
// Where the page draws views (packages/ui), 友人 is V0.2's friends, handed
// what it reads and does by circle.ts; elsewhere it is the page below.

import { type AppContext, definePage, type Grants, type Item, local, PAGE_SERVICES, type Page, record, s, ui, v } from "@pol/app-kit";
import { WHERE_MAX } from "@pol/app-kit/views/friends";
import { circleOf } from "./circle.ts";

export const name = "friends";
export const inject = [...PAGE_SERVICES, "data"] as const;
export const grants: Grants = {
  keys: { types: ["link/know"] },
  data: { read: ["name/pet"], write: ["name/pet"] },
};

export const Knows = record("link/know", s.object({ where: s.optional(s.string(WHERE_MAX)) }));
export const PetNames = local("name/pet", s.object({ name: s.string(40) }));

type Ctx = AppContext<(typeof inject)[number]>;
type Tab = "friends" | "sent" | "asked";

interface State {
  /** Every link/know written to the city; whose friends they make is worked out for whoever is reading. */
  links: Item<object>[];
  /** My names for people, by their DID. */
  names: Record<string, string>;
  tab: Tab;
  /** The DID being pasted on the add page. */
  paste: string;
  /** The name being typed on a person's page, and whose it is. */
  pet: { did: string; name: string } | undefined;
}

interface Circle {
  readonly friends: string[];
  /** I signed, they have not. */
  readonly sent: string[];
  /** They signed, I have not. */
  readonly asked: string[];
}

const isDid = (text: string): boolean => /^did:\S+$/.test(text);

/** Sorts the people around `me` by which halves are signed. */
export function circle(me: string | undefined, links: readonly Item<object>[]): Circle {
  // Nobody is signed in on this device: there is no one for the records to be around.
  if (me === undefined) return { friends: [], sent: [], asked: [] };
  const mine = new Set(links.filter((l) => l.by === me && l.key !== me && isDid(l.key)).map((l) => l.key));
  const theirs = new Set(links.filter((l) => l.key === me && l.by !== me).map((l) => l.by));
  return {
    friends: [...mine].filter((did) => theirs.has(did)),
    sent: [...mine].filter((did) => !theirs.has(did)),
    asked: [...theirs].filter((did) => !mine.has(did)),
  };
}

const EMPTY: Record<Tab, string> = {
  friends: "还没有友人。",
  sent: "没有在等确认的人。",
  asked: "没有人想认识你。",
};

export function apply(ctx: Ctx): void {
  ctx.views.show("friends", circleOf(ctx, Knows, PetNames));

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const [links, pets] = await Promise.all([Knows.list(ctx.store, { to: city.did }), PetNames.list(ctx.data)]);
    page.set({ links, names: Object.fromEntries(pets.filter((p) => p.value.name !== "").map((p) => [p.key, p.value.name])) });
  };

  /** Signs my half; `then` is where the page goes once it is written. */
  const know = (page: Page<State>, did: string, then?: () => void): void =>
    page.run(async () => {
      await Knows.put(ctx.store, { key: did, to: ctx.city.now().did, body: {} });
      then?.();
      await load(page);
    });

  const forget = (page: Page<State>, did: string): void =>
    page.run(async () => {
      await Knows.remove(ctx.store, { key: did, to: ctx.city.now().did });
      await load(page);
    });

  const saveName = (page: Page<State>, did: string, text: string): void =>
    page.run(async () => {
      await PetNames.put(ctx.data, did, { name: text.trim() });
      page.set({ pet: undefined });
      await load(page);
    });

  const home = (page: Page<State>): ui.View => {
    const city = ctx.city.now();
    const around = circle(city.me, page.state.links);
    const inCity = new Set(city.residents);
    const { tab } = page.state;
    const people = around[tab];
    return ui.page(
      {
        title: "友人",
        sub: `${around.friends.length} 位友人`,
        actions: ui.button("认识", () => page.go("add"), { tone: "accent", icon: "i-plus" }),
      },
      ui.tabs<Tab>(
        [
          ["friends", "友人"],
          ["sent", `等对方确认${around.sent.length > 0 ? ` ${around.sent.length}` : ""}`],
          ["asked", `想认识你${around.asked.length > 0 ? ` ${around.asked.length}` : ""}`],
        ],
        tab,
        (to) => page.set({ tab: to }),
      ),
      people.length === 0
        ? ui.empty(page.busy ? "正在读取…" : EMPTY[tab])
        : ui.list(
            ...people.map((did) =>
              ui.row({
                title: ui.who(did, page.state.names[did]),
                end: [
                  inCity.has(did) && ui.chip("同城"),
                  tab === "asked" && ui.button("确认", () => know(page, did), { tone: "accent", small: true, disabled: page.busy }),
                ],
                onClick: () => page.go(`p/${did}`),
              }),
            ),
          ),
    );
  };

  const add = (page: Page<State>): ui.View => {
    const { me } = ctx.city.now();
    const did = page.state.paste.trim();
    const ok = me !== undefined && isDid(did) && did !== me;
    const sent = (): void => {
      page.set({ paste: "", tab: circle(me, page.state.links).asked.includes(did) ? "friends" : "sent" });
      page.go("");
    };
    return ui.page(
      { title: "认识", back: () => page.go("") },
      me === undefined
        ? ui.empty("这台设备上还没有身份。")
        : ui.section(
            "我的 DID",
            v("qr", { value: me }),
            v("p", {}, v("code", {}, me)),
            ui.note("让对方扫码或复制。扫码要等设备提供相机。"),
          ),
      ui.section(
        "对方的 DID",
        ui.form(
          ui.field(
            "粘贴对方的 DID",
            ui.input(page.state.paste, (paste) => page.set({ paste }), { placeholder: "did:…" }),
            did === me ? "这是你自己。" : did !== "" && !ok ? "要以 did: 开头。" : undefined,
          ),
          ui.actions(ui.button("认识", () => know(page, did, sent), { tone: "accent", disabled: page.busy || !ok })),
        ),
      ),
    );
  };

  const person = (page: Page<State>, did: string): ui.View => {
    const city = ctx.city.now();
    const around = circle(city.me, page.state.links);
    const kept = page.state.names[did] ?? "";
    const typed = page.state.pet?.did === did ? page.state.pet.name : kept;
    const isFriend = around.friends.includes(did);
    const iSigned = isFriend || around.sent.includes(did);
    const asked = around.asked.includes(did);
    const standing = isFriend
      ? ui.chip("友人", "ok")
      : iSigned
        ? ui.chip("等对方确认")
        : asked
          ? ui.chip("想认识你", "accent")
          : ui.chip("还不认识");
    return ui.page(
      { title: kept === "" ? ui.short(did) : kept, back: () => page.go("") },
      ui.facts(["DID", v("code", {}, did)], ["关系", standing], city.residents.includes(did) && ["所在", ui.chip("同城")]),
      ui.form(
        ui.field(
          "我给的名字",
          ui.input(typed, (text) => page.set({ pet: { did, name: text } })),
          "只留在这台设备上。",
        ),
        ui.actions(
          ui.button("保存", () => saveName(page, did, typed), { disabled: page.busy || typed.trim() === kept || typed.length > 40 }),
        ),
      ),
      did !== city.me &&
        ui.actions(
          iSigned
            ? ui.button("忘记", () => forget(page, did), { tone: "bad", disabled: page.busy })
            : ui.button(asked ? "确认" : "认识", () => know(page, did), { tone: "accent", disabled: page.busy || !isDid(did) }),
        ),
    );
  };

  definePage<State>(ctx, {
    state: { links: [], names: {}, tab: "friends", paste: "", pet: undefined },
    load,
    render: (page) => (page.path[0] === "add" ? add(page) : page.path[0] === "p" ? person(page, page.path.slice(1).join("/")) : home(page)),
  });
}
